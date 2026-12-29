//! Instance signing keys and JWKS, ported from `services/tokens.ts` and
//! `modules/jwks.ts`.
//!
//! Private JWKs are sealed with `ORBITID_ENCRYPTION_KEY` in exactly the format
//! the TypeScript server uses, so keys created before the port keep working.
//! The process caches only one decrypted signer, scoped to the instance
//! environment and stored key material. The active key
//! is always read from Postgres, and creation/rotation runs under a Postgres
//! advisory lock so replicas booting together cannot create two active keys.

use std::sync::{Arc, Mutex, Weak};

use orbitid_core::http::now;
use serde_json::Value;

mod lifecycle;
pub use lifecycle::{revoke_signing_key, rotate_signing_key};

use orbitid_core::crypto::{decrypt, encrypt, random_token};
use orbitid_core::error::{error_codes, OrbitError, Result};
use orbitid_core::models::SigningKeyRow;
use orbitid_core::AppState;

use crate::jwt::{Jwk, JwkError, JwsAlgorithm};
use crate::limits::run_cpu;

/// Wire algorithm for every instance key (TS `const ALG = "RS256"`).
pub const INSTANCE_KEY_ALGORITHM: &str = "RS256";
const ADVISORY_LOCK: i64 = 0x4f52_4249_545f_4b59;

/// A first-boot failure that names the cause instead of silently minting a key.
pub const UNREADABLE_KEY_HINT: &str = "Restore the key value this instance was created with: a different key cannot read the stored signing keys, and generating new ones would sign every user out. No key was regenerated.";

struct LoadedKey {
    algorithm: JwsAlgorithm,
    key: Jwk,
}

struct CachedSigner {
    env: Weak<orbitid_core::config::Env>,
    ciphertext: String,
    public: Value,
    loaded: Arc<LoadedKey>,
}

static SIGNER: Mutex<Option<CachedSigner>> = Mutex::new(None);

/// The currently active instance signing key.
#[derive(Clone, Debug)]
pub struct ActiveSigningKey {
    pub row: SigningKeyRow,
    /// Sanitized public RSA verification key.
    pub public_jwk: Value,
}

/// Result of minting a new signing key.
#[derive(Clone, Debug)]
pub struct GeneratedSigningKey {
    pub kid: String,
    pub public_jwk: Value,
}

struct PreparedKey {
    kid: String,
    public_jwk: Value,
    encrypted_private_jwk: String,
}

/// Only these public RSA fields may cross the JWKS boundary. A stored
/// algorithm (including one from a backup) never selects the signing policy.
fn public_key(row: &SigningKeyRow) -> Result<Value> {
    let jwk = &row.public_jwk.0;
    if row.alg != INSTANCE_KEY_ALGORITHM
        || row.kid.is_empty()
        || jwk["kty"] != "RSA"
        || jwk["use"] != "sig"
        || jwk["alg"] != INSTANCE_KEY_ALGORITHM
        || jwk["kid"] != row.kid
    {
        return Err(OrbitError::internal(format!(
            "Invalid RS256 signing key {}",
            row.kid
        )));
    }
    let public = serde_json::json!({
        "kty":"RSA", "use":"sig", "alg": INSTANCE_KEY_ALGORITHM,
        "kid":row.kid, "n":jwk["n"], "e":jwk["e"]
    });
    Jwk::from_value(&public).map_err(jwt_error)?;
    Ok(public)
}

fn parse_key(encryption_key: &str, row: &SigningKeyRow) -> Result<LoadedKey> {
    let algorithm = JwsAlgorithm::RS256;
    let plaintext = decrypt(encryption_key, &row.private_jwk_enc).map_err(|_| {
        OrbitError::internal(format!(
            "Cannot decrypt signing key \"{}\" with the configured ORBITID_ENCRYPTION_KEY",
            row.kid
        ))
    })?;
    let value: Value = serde_json::from_str(&plaintext).map_err(|_| {
        OrbitError::internal(format!(
            "Signing key \"{}\" does not contain a JSON private JWK",
            row.kid
        ))
    })?;
    let key = Jwk::from_value(&value).map_err(|error| {
        OrbitError::internal(format!(
            "Signing key \"{}\" is not a usable JWK: {error}",
            row.kid
        ))
    })?;
    if !matches!(
        &key,
        Jwk::Rsa {
            private: Some(_),
            ..
        }
    ) || !key.supports(algorithm)
        || value
            .get("alg")
            .is_some_and(|alg| alg != INSTANCE_KEY_ALGORITHM)
        || value.get("kid").is_some_and(|kid| kid != &row.kid)
        || value.get("use").is_some_and(|usage| usage != "sig")
        || value["n"] != row.public_jwk.0["n"]
        || value["e"] != row.public_jwk.0["e"]
    {
        return Err(OrbitError::internal(format!(
            "Signing key \"{}\" does not match algorithm {}",
            row.kid, row.alg
        )));
    }
    Ok(LoadedKey { algorithm, key })
}

/// Validate an imported key inside the restore transaction, before committing.
pub fn validate_imported_key(encryption_key: &str, row: &SigningKeyRow) -> Result<()> {
    public_key(row)?;
    if row.active || row.activate_at.is_some() {
        parse_key(encryption_key, row)?;
    }
    Ok(())
}

fn load_key(state: &AppState, row: &SigningKeyRow) -> Result<Arc<LoadedKey>> {
    let public = public_key(row)?;
    let env = Arc::downgrade(&state.env);
    {
        let cache = SIGNER.lock().unwrap_or_else(|poison| poison.into_inner());
        if let Some(cached) = cache.as_ref() {
            if cached.env.ptr_eq(&env)
                && cached.ciphertext == row.private_jwk_enc
                && cached.public == public
            {
                return Ok(Arc::clone(&cached.loaded));
            }
        }
    }
    let loaded = Arc::new(parse_key(&state.env.encryption_key, row)?);
    let mut cache = SIGNER.lock().unwrap_or_else(|poison| poison.into_inner());
    *cache = Some(CachedSigner {
        env,
        ciphertext: row.private_jwk_enc.clone(),
        public,
        loaded: Arc::clone(&loaded),
    });
    Ok(loaded)
}

async fn prepare_key(state: &AppState) -> Result<PreparedKey> {
    let kid = random_token(9);
    let encryption_key = state.env.encryption_key.clone();
    let generation_kid = kid.clone();
    run_cpu(move || {
        let mut rng = rand_core::OsRng;
        let private = rsa::RsaPrivateKey::new(&mut rng, 2048).map_err(|error| {
            OrbitError::internal(format!("Could not generate an RSA key: {error}"))
        })?;
        let algorithm = JwsAlgorithm::RS256;
        let key = Jwk::Rsa {
            kid: Some(generation_kid.clone()),
            alg: Some(algorithm),
            use_: Some("sig".into()),
            public: rsa::RsaPublicKey::from(&private),
            private: Some(private),
        };
        let public_jwk = key.to_value(false);
        let private_json = serde_json::to_string(&key.to_value(true)).map_err(|error| {
            OrbitError::internal(format!("Could not serialize signing key: {error}"))
        })?;
        let encrypted = encrypt(&encryption_key, &private_json).map_err(|error| {
            OrbitError::internal(format!("Could not encrypt signing key: {error}"))
        })?;
        Ok(PreparedKey {
            kid: generation_kid,
            public_jwk,
            encrypted_private_jwk: encrypted,
        })
    })
    .await?
}

fn clear_cache() {
    *SIGNER.lock().unwrap_or_else(|poison| poison.into_inner()) = None;
}

/// Ensure the first signer exists or request a staged replacement. A second
/// signer can never be made active directly through this compatibility API.
pub async fn generate_signing_key(state: &AppState, active: bool) -> Result<GeneratedSigningKey> {
    let row = if active {
        lifecycle::current(state).await?
    } else {
        let kid = rotate_signing_key(state).await?;
        sqlx::query_as("SELECT * FROM signing_keys WHERE kid=$1")
            .bind(kid)
            .fetch_one(&state.pool)
            .await?
    };
    Ok(GeneratedSigningKey {
        public_jwk: public_key(&row)?,
        kid: row.kid,
    })
}

pub async fn get_active_signing_key(state: &AppState) -> Result<ActiveSigningKey> {
    let row = lifecycle::current(state).await?;
    load_key(state, &row)?;
    Ok(ActiveSigningKey {
        public_jwk: public_key(&row)?,
        row,
    })
}

async fn visible_keys(state: &AppState, publish: bool) -> Result<Vec<Value>> {
    let active = lifecycle::current(state).await?;
    {
        let mut cache = SIGNER.lock().unwrap_or_else(|poison| poison.into_inner());
        if cache
            .as_ref()
            .is_some_and(|cached| cached.public["kid"] != active.kid)
        {
            *cache = None;
        }
    }
    let rows = sqlx::query_as::<_, SigningKeyRow>(
        "SELECT * FROM signing_keys
        WHERE revoked_at IS NULL AND (retire_at IS NULL OR retire_at > $1)
        AND ($2 OR activate_at IS NULL) ORDER BY created_at,kid",
    )
    .bind(now())
    .bind(publish)
    .fetch_all(&state.pool)
    .await?;
    rows.iter().map(public_key).collect()
}

/// All JWKS routes include staged verification material.
pub async fn get_jwks(state: &AppState) -> Result<Vec<Value>> {
    visible_keys(state, true).await
}

/// Local verifiers only accept keys that have already signed.
pub async fn verification_keys(state: &AppState) -> Result<Vec<Value>> {
    visible_keys(state, false).await
}

/// Only a completely empty installation can bootstrap its first signing key.
pub fn validate_active_signer(rows: &[SigningKeyRow]) -> Result<()> {
    if !rows.is_empty() && rows.iter().filter(|row| row.active).count() != 1 {
        return Err(OrbitError::internal(
            "A nonempty signing key set must contain exactly one active signer",
        ));
    }
    Ok(())
}

/// Validate all published public keys and decrypt active and staged signers
/// before the server accepts traffic.
pub async fn assert_signing_keys_readable(state: &AppState) -> Result<()> {
    let rows = sqlx::query_as::<_, SigningKeyRow>("SELECT * FROM signing_keys")
        .fetch_all(&state.pool)
        .await?;
    validate_active_signer(&rows)?;
    let at = now();
    for row in rows
        .iter()
        .filter(|row| row.revoked_at.is_none() && row.retire_at.is_none_or(|expiry| expiry > at))
    {
        if let Err(cause) = validate_imported_key(&state.env.encryption_key, row) {
            let hint = if row.active || row.activate_at.is_some() {
                UNREADABLE_KEY_HINT
            } else {
                "Check the stored public key before serving JWKS."
            };
            return Err(OrbitError::internal(format!(
                "Cannot validate signing key \"{}\": {}. {}",
                row.kid, cause.message, hint
            )));
        }
    }
    Ok(())
}

/// An expired ID token remains usable for RP logout for thirty days.
pub const LOGOUT_HINT_GRACE_SECONDS: i64 = 30 * 86_400;

/// Account for the actual signed expiry, including long-lived template and
/// machine tokens. Reserve one extra hour to avoid writing on every signature.
/// NULL is deliberately unbounded for keys imported without issuance history.
async fn reserve_expiry(state: &AppState, row: &SigningKeyRow, claims: &Value) -> Result<bool> {
    let exp = claims["exp"]
        .as_i64()
        .ok_or_else(|| OrbitError::internal("Missing JWT expiry"))?;
    let hint = if claims.get("at_hash").is_some() {
        LOGOUT_HINT_GRACE_SECONDS
    } else {
        0
    };
    let until = exp.saturating_add(hint + 60).saturating_mul(1000);
    if row.retain_until.is_some_and(|previous| previous < until) {
        return Ok(sqlx::query(
            "UPDATE signing_keys SET retain_until=GREATEST(retain_until,$2)
            WHERE kid=$1 AND active AND revoked_at IS NULL AND retain_until IS NOT NULL",
        )
        .bind(&row.kid)
        .bind(until.saturating_add(3_600_000))
        .execute(&state.pool)
        .await?
        .rows_affected()
            == 1);
    }
    Ok(sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM signing_keys WHERE kid=$1 AND active AND revoked_at IS NULL)",
    )
    .bind(&row.kid)
    .fetch_one(&state.pool)
    .await?)
}

/// A rotation between lookup and the final database check discards the
/// signature. A caller pinning a specific kid never gets a different one.
pub(crate) async fn sign_with_instance_key(
    state: &AppState,
    claims: &Value,
    kid: Option<&str>,
) -> Result<String> {
    for _ in 0..2 {
        let row = lifecycle::current(state).await?;
        if kid.is_some_and(|kid| kid != row.kid) {
            return Err(OrbitError::internal("Requested signing key is not active"));
        }
        let loaded = load_key(state, &row)?;
        let signed = crate::jwt::sign_jws(claims, loaded.algorithm, &loaded.key, Some(&row.kid))
            .map_err(jwt_error)?;
        if reserve_expiry(state, &row, claims).await? {
            return Ok(signed);
        }
        clear_cache();
    }
    Err(OrbitError::internal("Signing key changed during issuance"))
}

pub(crate) fn jwt_error(error: JwkError) -> OrbitError {
    match error {
        JwkError::Expired | JwkError::NotYetValid => {
            OrbitError::unauthorized(error_codes::AUTHENTICATION_INVALID, "Invalid session token")
        }
        _ => OrbitError::internal(format!("JWT operation failed: {error}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unreadable_hint_mentions_the_cause() {
        assert!(UNREADABLE_KEY_HINT.contains("No key was regenerated"));
    }
}
