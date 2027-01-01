//! Identifier availability and instance restriction checks for sign-up.

use orbitid_core::error::{error_codes, OrbitError, Result};
use orbitid_core::http::now;
use orbitid_core::models::SignUpRow;
use orbitid_core::settings::types::SignUpMode;
use orbitid_core::settings::InstanceSettings;
use orbitid_core::state::AppState;
use orbitid_identity::restrictions::{assert_identifiers_allowed_on, IdentifiersToCheck};
use orbitid_identity::users::{find_email, normalize_email};

use crate::state::SignUpFields;

fn matches_domain_pattern(identifier: &str, pattern: &str) -> bool {
    let Some(domain) = identifier.split('@').nth(1).map(str::to_lowercase) else {
        return false;
    };
    let trimmed = pattern
        .trim_start_matches('*')
        .trim_start_matches('@')
        .to_lowercase();
    if pattern.starts_with('@') || pattern.starts_with("*@") {
        domain == trimmed || domain.ends_with(&format!(".{trimmed}"))
    } else {
        identifier.to_lowercase() == pattern.to_lowercase()
    }
}

#[derive(Debug, Clone, Default)]
pub struct SignUpIdentifierOptions {
    /// [`invitation_admits`] this address.
    pub invited: bool,
    pub verified_email: bool,
}

/// Whether the invitation this sign-up was started with, to the instance or to
/// an organization, is still open and was sent to `email`.
pub async fn invitation_admits(
    executor: impl sqlx::PgExecutor<'_>,
    row: &SignUpRow,
    email: Option<&str>,
) -> Result<bool> {
    let (Some(email), true) = (
        email,
        row.invitation_id.is_some() || row.org_invitation_id.is_some(),
    ) else {
        return Ok(false);
    };
    Ok(sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM invitations WHERE id = $1 AND email = $3 \
             AND status = 'pending' AND (expires_at IS NULL OR expires_at > $4)) \
         OR EXISTS(SELECT 1 FROM organization_invitations WHERE id = $2 AND email = $3 \
             AND status = 'pending' AND (expires_at IS NULL OR expires_at > $4))",
    )
    .bind(&row.invitation_id)
    .bind(&row.org_invitation_id)
    .bind(normalize_email(email))
    .bind(now())
    .fetch_one(executor)
    .await?)
}

/// The address this sign-up's open invitation was sent to, unless an account has
/// verified it already.
pub(super) async fn invited_email(state: &AppState, row: &SignUpRow) -> Result<Option<String>> {
    if row.invitation_id.is_none() && row.org_invitation_id.is_none() {
        return Ok(None);
    }
    Ok(sqlx::query_scalar(
        "SELECT i.email FROM ( \
             SELECT email, status, expires_at FROM invitations WHERE id = $1 \
             UNION ALL \
             SELECT email, status, expires_at FROM organization_invitations WHERE id = $2 \
         ) i WHERE i.status = 'pending' AND (i.expires_at IS NULL OR i.expires_at > $3) \
         AND NOT EXISTS (SELECT 1 FROM email_addresses e WHERE e.email = i.email AND e.verified) \
         LIMIT 1",
    )
    .bind(&row.invitation_id)
    .bind(&row.org_invitation_id)
    .bind(now())
    .fetch_optional(&state.pool)
    .await?)
}

async fn is_allowlisted(executor: impl sqlx::PgExecutor<'_>, email: &str) -> Result<bool> {
    let patterns: Vec<String> = sqlx::query_scalar("SELECT identifier FROM allowlist_identifiers")
        .fetch_all(executor)
        .await?;
    Ok(patterns
        .iter()
        .any(|pattern| matches_domain_pattern(email, pattern)))
}

/// The sign-up mode and the allowlist, which an invitation lifts.
fn assert_open_to_everyone(settings: &InstanceSettings, allowlisted: bool) -> Result<()> {
    let (code, message) = if settings.restrictions.allowlist_enabled && !allowlisted {
        (
            error_codes::SIGN_UP_RESTRICTED,
            "Sign-ups are restricted to allowlisted identifiers",
        )
    } else if settings.sign_up.mode == SignUpMode::Waitlist {
        (
            error_codes::WAITLIST_MODE,
            "Sign-ups are currently limited to the waitlist",
        )
    } else if settings.sign_up.mode == SignUpMode::Restricted && !allowlisted {
        (
            error_codes::SIGN_UP_RESTRICTED,
            "Sign-ups are restricted on this instance",
        )
    } else {
        return Ok(());
    };
    Err(OrbitError::unprocessable(code, message)
        .with_meta(serde_json::json!({ "param_name": "email_address" })))
}

/// The instance's rules on who may sign up: the blocklist for everyone, the
/// sign-up mode and the allowlist unless `invited`. They are checked when a
/// sign-up names its identifiers, and again when it creates the account: that is
/// the check nothing gets around, and until then an invitation can be revoked.
pub(super) async fn assert_may_sign_up_on(
    conn: &mut sqlx::PgConnection,
    state: &AppState,
    email: Option<&str>,
    phone: Option<&str>,
    invited: bool,
) -> Result<()> {
    let settings = state.settings.get();
    let email = email.map(normalize_email);
    let refused = |message: &str| {
        OrbitError::unprocessable(error_codes::IDENTIFIER_NOT_ALLOWED, message)
            .with_meta(serde_json::json!({ "param_name": "email_address" }))
    };
    if let Some(email) = &email {
        let local = email.split('@').next().unwrap_or_default();
        if settings.restrictions.block_email_subaddresses && local.contains('+') {
            return Err(refused("Email subaddresses are not allowed"));
        }
        let blocked: Vec<String> =
            sqlx::query_scalar("SELECT identifier FROM blocklist_identifiers")
                .fetch_all(&mut *conn)
                .await?;
        if blocked
            .iter()
            .any(|pattern| matches_domain_pattern(email, pattern))
        {
            return Err(refused("This identifier is not allowed"));
        }
    }
    if !invited {
        match &email {
            Some(email) => {
                let allowlisted = is_allowlisted(&mut *conn, email).await?;
                assert_open_to_everyone(&settings, allowlisted)?;
            }
            // Nothing that could be on a list. A phone number is looked up below.
            None if phone.is_none() => assert_open_to_everyone(&settings, false)?,
            None => {}
        }
    }
    assert_identifiers_allowed_on(
        conn,
        state,
        &IdentifiersToCheck {
            emails: email.into_iter().collect(),
            phones: phone.map(str::to_string).into_iter().collect(),
            invited,
        },
        false,
    )
    .await?;
    Ok(())
}

/// Rejects identifiers already claimed or blocked by instance restrictions.
pub async fn assert_sign_up_identifiers(
    state: &AppState,
    fields: &SignUpFields,
    opts: &SignUpIdentifierOptions,
) -> Result<()> {
    let settings = state.settings.get();
    let email = fields.email_address.as_deref().map(normalize_email);
    if fields.phone_number.is_some() && !settings.attributes.phone_number.enabled {
        return Err(OrbitError::unprocessable(
            error_codes::FORM_PARAM_UNKNOWN,
            "Phone numbers are disabled for this instance",
        )
        .with_meta(serde_json::json!({ "param_name": "phone_number" })));
    }
    if fields.username.is_some() && !settings.attributes.username.enabled {
        return Err(OrbitError::unprocessable(
            error_codes::FORM_PARAM_UNKNOWN,
            "Usernames are disabled for this instance",
        )
        .with_meta(serde_json::json!({ "param_name": "username" })));
    }
    if let Some(email) = &email {
        let holder = find_email(state, email).await?;
        let will_verify =
            settings.attributes.email_address.verify_at_sign_up || opts.verified_email;
        if holder
            .as_ref()
            .map(|holder| holder.verified || (!will_verify && holder.user_id.is_some()))
            .unwrap_or(false)
        {
            return Err(OrbitError::unprocessable(
                error_codes::FORM_IDENTIFIER_EXISTS,
                "That email address is already in use",
            )
            .with_meta(serde_json::json!({ "param_name": "email_address" })));
        }
        if !settings.attributes.email_address.enabled {
            return Err(OrbitError::unprocessable(
                error_codes::FORM_PARAM_UNKNOWN,
                "Email addresses are disabled for this instance",
            )
            .with_meta(serde_json::json!({ "param_name": "email_address" })));
        }
    }
    let mut conn = state.pool.acquire().await?;
    assert_may_sign_up_on(
        &mut conn,
        state,
        email.as_deref(),
        fields.phone_number.as_deref(),
        opts.invited,
    )
    .await
}
