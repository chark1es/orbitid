//! Serialize publication, promotion and withdrawal across replicas. Never
//! regenerate a missing active key by promoting a historical one.
use super::{
    prepare_key, validate_imported_key, PreparedKey, ADVISORY_LOCK, INSTANCE_KEY_ALGORITHM,
};
use orbitid_core::{
    db::finish_transaction,
    error::{not_found, OrbitError, Result},
    http::now,
    models::SigningKeyRow,
    AppState,
};
use sqlx::PgConnection;

// Five minutes of HTTP freshness followed by the SDK's ten-minute cache.
// The extra minute covers clock skew and transaction visibility.
const PUBLISH_MS: i64 = 16 * 60_000;

async fn lock(conn: &mut PgConnection) -> Result<()> {
    sqlx::query("SELECT pg_advisory_xact_lock($1)")
        .bind(ADVISORY_LOCK)
        .execute(conn)
        .await?;
    Ok(())
}

async fn insert(conn: &mut PgConnection, key: &PreparedKey, active: bool) -> Result<SigningKeyRow> {
    let published = now();
    Ok(sqlx::query_as(
        "INSERT INTO signing_keys
        (kid, alg, public_jwk, private_jwk_enc, active, created_at, activate_at, retain_until)
        VALUES ($1,$2,$3,$4,$5,$6,$7,0) RETURNING *",
    )
    .bind(&key.kid)
    .bind(INSTANCE_KEY_ALGORITHM)
    .bind(sqlx::types::Json(&key.public_jwk))
    .bind(&key.encrypted_private_jwk)
    .bind(active)
    .bind(published)
    .bind((!active).then_some(published + PUBLISH_MS))
    .fetch_one(conn)
    .await?)
}

async fn promote(
    conn: &mut PgConnection,
    state: &AppState,
    emergency: bool,
) -> Result<Option<SigningKeyRow>> {
    let at = now();
    let next: Option<SigningKeyRow> = sqlx::query_as("SELECT * FROM signing_keys WHERE activate_at IS NOT NULL AND (activate_at <= $1 OR $2) FOR UPDATE")
        .bind(at).bind(emergency).fetch_optional(&mut *conn).await?;
    let Some(next) = next else { return Ok(None) };
    validate_imported_key(&state.env.encryption_key, &next)?;
    super::clear_cache();
    sqlx::query("UPDATE signing_keys SET active=false, rotated_at=$1, private_jwk_enc='',
        retire_at=CASE WHEN retain_until IS NULL THEN NULL ELSE GREATEST(retain_until,$1) END WHERE active")
        .bind(at).execute(&mut *conn).await?;
    Ok(Some(
        sqlx::query_as(
            "UPDATE signing_keys SET active=true, activate_at=NULL WHERE kid=$1 RETURNING *",
        )
        .bind(next.kid)
        .fetch_one(conn)
        .await?,
    ))
}

pub(super) async fn current(state: &AppState) -> Result<SigningKeyRow> {
    let row: Option<SigningKeyRow> = sqlx::query_as(
        "SELECT * FROM signing_keys WHERE active
        AND NOT EXISTS (SELECT 1 FROM signing_keys WHERE activate_at <= $1)",
    )
    .bind(now())
    .fetch_optional(&state.pool)
    .await?;
    if let Some(row) = row {
        return Ok(row);
    }
    // Key generation never holds a database connection.
    let empty: bool = sqlx::query_scalar("SELECT NOT EXISTS (SELECT 1 FROM signing_keys)")
        .fetch_one(&state.pool)
        .await?;
    let prepared = if empty {
        Some(prepare_key(state).await?)
    } else {
        None
    };
    let mut tx = state.pool.begin().await?;
    let result = async {
        lock(&mut tx).await?;
        if let Some(row) = promote(&mut tx, state, false).await? {
            return Ok(row);
        }
        if let Some(row) = sqlx::query_as("SELECT * FROM signing_keys WHERE active")
            .fetch_optional(&mut *tx)
            .await?
        {
            return Ok(row);
        }
        if let Some(key) = prepared {
            let still_empty: bool =
                sqlx::query_scalar("SELECT NOT EXISTS (SELECT 1 FROM signing_keys)")
                    .fetch_one(&mut *tx)
                    .await?;
            if still_empty {
                return insert(&mut tx, &key, true).await;
            }
        }
        Err(OrbitError::internal(
            "No active signing key. Restore the active key before starting.",
        ))
    }
    .await;
    finish_transaction(tx, result).await
}

/// Repeated requests during prepublication return the same pending key.
pub async fn rotate_signing_key(state: &AppState) -> Result<String> {
    let current = current(state).await?;
    validate_imported_key(&state.env.encryption_key, &current)?;
    if let Some(kid) =
        sqlx::query_scalar("SELECT kid FROM signing_keys WHERE activate_at IS NOT NULL")
            .fetch_optional(&state.pool)
            .await?
    {
        return Ok(kid);
    }
    let key = prepare_key(state).await?;
    let mut tx = state.pool.begin().await?;
    let result = async {
        lock(&mut tx).await?;
        if let Some(kid) =
            sqlx::query_scalar("SELECT kid FROM signing_keys WHERE activate_at IS NOT NULL")
                .fetch_optional(&mut *tx)
                .await?
        {
            return Ok(kid);
        }
        Ok(insert(&mut tx, &key, false).await?.kid)
    }
    .await;
    finish_transaction(tx, result).await
}

/// Emergency withdrawal is immediate. Activate a staged replacement early
/// or publish a fresh signer in the same transaction as withdrawal.
pub async fn revoke_signing_key(state: &AppState, kid: &str) -> Result<()> {
    let mut replacement = None;
    loop {
        let mut tx = state.pool.begin().await?;
        let result: Result<bool> = async {
            lock(&mut tx).await?;
            let active: bool =
                sqlx::query_scalar("SELECT active FROM signing_keys WHERE kid=$1 FOR UPDATE")
                    .bind(kid)
                    .fetch_optional(&mut *tx)
                    .await?
                    .ok_or_else(|| not_found("Signing key"))?;
            let needs_replacement = active && promote(&mut tx, state, true).await?.is_none();
            if needs_replacement && replacement.is_none() {
                return Ok(false);
            }
            sqlx::query(
                "UPDATE signing_keys SET active=false, activate_at=NULL, private_jwk_enc='',
                revoked_at=COALESCE(revoked_at,$2) WHERE kid=$1",
            )
            .bind(kid)
            .bind(now())
            .execute(&mut *tx)
            .await?;
            if let (true, Some(key)) = (needs_replacement, &replacement) {
                insert(&mut tx, key, true).await?;
            }
            Ok(true)
        }
        .await;
        if finish_transaction(tx, result).await? {
            super::clear_cache();
            return Ok(());
        }
        replacement = Some(prepare_key(state).await?);
    }
}
