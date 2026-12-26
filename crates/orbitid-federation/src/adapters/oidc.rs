//! Fixed trust anchors for built-in OpenID Connect clients.
use jsonwebtoken::Algorithm;
use orbitid_core::{AppState, OrbitError};
use serde_json::Value;

use crate::config::OAuthProviderConfig;
use crate::error::callback_error;
use crate::jwt::IdTokenPolicy;
use crate::oauth::OAuthTokenSet;
use crate::profiles::tokens_from_arctic;

pub(super) fn issuer(key: &str) -> Option<&'static str> {
    Some(match key {
        "google" => "https://accounts.google.com",
        "line" => "https://access.line.me",
        "xero" => "https://identity.xero.com",
        "slack" => "https://slack.com",
        "linkedin_oidc" => "https://www.linkedin.com/oauth",
        "huggingface" => "https://huggingface.co",
        "microsoft" => "https://login.microsoftonline.com",
        _ => return None,
    })
}

pub(super) fn uses_oidc(cfg: &OAuthProviderConfig) -> bool {
    issuer(&cfg.key).is_some() && cfg.scopes.iter().any(|s| s == "openid")
}

// The common endpoint serves multiple tenants. Only a GUID may select a
// tenant under Microsoft's fixed origin. Never use a token-supplied URL.
fn tenant_id(tid: &str) -> bool {
    tid.len() == 36
        && tid.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_hexdigit(),
        })
}

pub(super) async fn tokens(
    state: Option<&AppState>,
    cfg: &OAuthProviderConfig,
    data: &Value,
    nonce: Option<&str>,
) -> Result<OAuthTokenSet, OrbitError> {
    let mut tokens = tokens_from_arctic(data)?;
    if !uses_oidc(cfg) {
        return Ok(tokens);
    }
    crate::oidc::require_bearer(data)?;
    if nonce.is_none() {
        return Err(callback_error("Missing OIDC nonce"));
    }
    let token = tokens
        .id_token
        .as_deref()
        .ok_or_else(|| callback_error("Missing OIDC ID token"))?;
    let issuer = issuer(&cfg.key).ok_or_else(|| callback_error("Missing OIDC issuer"))?;
    let mut policy = IdTokenPolicy {
        issuer,
        audience: &cfg.client_id,
        nonce,
        leeway: 60,
    };
    let tenant_issuer;
    let keys = match cfg.key.as_str() {
        "google" => "https://www.googleapis.com/oauth2/v3/certs".to_owned(),
        "xero" => format!("{issuer}/.well-known/openid-configuration/jwks"),
        "slack" => format!("{issuer}/openid/connect/keys"),
        "linkedin_oidc" => format!("{issuer}/openid/jwks"),
        "huggingface" => format!("{issuer}/oauth/jwks"),
        "microsoft" => {
            let hint = crate::jwt::decode_claims(token)?;
            let tid = hint["tid"]
                .as_str()
                .filter(|s| tenant_id(s))
                .ok_or_else(|| callback_error("Invalid Microsoft tenant"))?;
            tenant_issuer = format!("{issuer}/{tid}/v2.0");
            policy.issuer = &tenant_issuer;
            format!("{issuer}/{tid}/discovery/v2.0/keys")
        }
        "line" => {
            tokens.id_token_claims = Some(policy.line_web(token, &cfg.client_secret)?);
            return Ok(tokens);
        }
        _ => return Err(callback_error("Missing OIDC signing keys")),
    };
    tokens.id_token_claims = Some(
        policy
            .remote(state, &keys, token, &[Algorithm::RS256])
            .await?,
    );
    Ok(tokens)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn tenant_is_a_guid_only() {
        assert!(tenant_id("00000000-0000-0000-0000-000000000000"));
        assert!(!tenant_id("common"));
        assert!(!tenant_id("00000000/0000-0000-0000-000000000000"));
    }
}
