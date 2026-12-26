//! Shared OpenID Connect relying-party checks.
use orbitid_core::{AppState, OrbitError};
use serde_json::Value;
use url::Url;

use crate::error::callback_invalid;

pub(crate) fn check_url(state: &AppState, raw: &str) -> Result<(), OrbitError> {
    let valid = Url::parse(raw).is_ok_and(|url| {
        url.host_str().is_some()
            && url.username().is_empty()
            && url.password().is_none()
            && url.fragment().is_none()
            && (url.scheme() == "https"
                || (url.scheme() == "http"
                    && state.settings.get().application.development_mode
                    && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))))
    });
    if !valid {
        return Err(callback_invalid(
            "OIDC URL refused: HTTPS is required outside local development",
        ));
    }
    Ok(())
}

pub(crate) fn check_issuer(
    state: &AppState,
    issuer: &str,
    discovery: Option<&str>,
) -> Result<(), OrbitError> {
    check_url(state, issuer)?;
    let prefix = issuer.strip_suffix('/').unwrap_or(issuer);
    if issuer.contains('?')
        || discovery.is_some_and(|url| {
            url.strip_suffix("/.well-known/openid-configuration") != Some(prefix)
        })
    {
        return Err(callback_invalid(
            "OIDC issuer does not match the discovery URL",
        ));
    }
    Ok(())
}

pub(crate) fn require_bearer(response: &Value) -> Result<(), OrbitError> {
    if !response
        .get("token_type")
        .and_then(Value::as_str)
        .is_some_and(|v| v.eq_ignore_ascii_case("Bearer"))
    {
        return Err(callback_invalid("Expected a Bearer token response"));
    }
    Ok(())
}

/// RFC 9207 §2.4. A provider without a configured issuer uses its own
/// callback path and provider-bound state. Never learn an issuer from a response.
pub fn valid_response_issuer(expected: Option<&str>, required: bool, actual: Option<&str>) -> bool {
    match (expected, actual) {
        (Some(expected), Some(actual)) => expected == actual,
        _ => !required,
    }
}

/// OIDC Core §5.3.2. Never transfer verification between different addresses.
pub fn merge_userinfo(mut claims: Value, info: Value) -> Result<Value, OrbitError> {
    let Some(user) = info.as_object() else {
        return Err(callback_invalid("Invalid OIDC UserInfo response"));
    };
    if claims["sub"].as_str().is_none() || info["sub"] != claims["sub"] {
        return Err(callback_invalid("OIDC UserInfo subject did not match"));
    }
    let id = claims.as_object_mut().expect("verified subject");
    let email_from_token = id
        .get("email")
        .and_then(Value::as_str)
        .is_some_and(|s| !s.is_empty());
    let same_email = id.get("email") == user.get("email");
    if !email_from_token {
        id.remove("email");
        id.remove("email_verified");
    }
    for (key, value) in user {
        if email_from_token && !same_email && key == "email_verified" {
            continue;
        }
        id.entry(key).or_insert_with(|| value.clone());
    }
    Ok(claims)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn callback_issuer_policy_is_bound_to_the_request() {
        assert!(valid_response_issuer(None, false, Some("optional")));
        assert!(!valid_response_issuer(None, true, None));
        assert!(!valid_response_issuer(Some("one"), true, None));
        assert!(!valid_response_issuer(Some("one"), false, Some("other")));
        assert!(valid_response_issuer(Some("one"), true, Some("one")));
    }

    #[test]
    fn userinfo_can_verify_the_identical_address() {
        let id = json!({"sub":"one", "email":"a@example.org"});
        let info = json!({"sub":"one", "email":"a@example.org", "email_verified":true});
        assert_eq!(
            merge_userinfo(id, info.clone()).unwrap()["email_verified"],
            true
        );
        for missing in [Value::Null, json!("")] {
            let id = json!({"sub":"one", "email":missing, "email_verified":false});
            assert_eq!(merge_userinfo(id, info.clone()).unwrap(), info);
        }
    }

    #[test]
    fn validates_token_type() {
        assert!(require_bearer(&json!({"token_type":"bearer"})).is_ok());
        assert!(require_bearer(&json!({"token_type":"unsupported"})).is_err());
        assert!(require_bearer(&json!({})).is_err());
    }

    #[test]
    fn userinfo_requires_matching_subject_and_keeps_email_pairs_together() {
        let id = json!({"sub":"one", "email":"a@example.org"});
        for info in [json!({}), json!({"sub":"two"}), Value::Null] {
            assert!(merge_userinfo(id.clone(), info).is_err());
        }
        let info =
            json!({"sub":"one", "email":"b@example.org", "email_verified":true, "name":"Bee"});
        let merged = merge_userinfo(id, info.clone()).unwrap();
        assert_eq!(merged["name"], "Bee");
        assert_eq!(merged["email"], "a@example.org");
        assert!(merged.get("email_verified").is_none());
        assert_eq!(
            merge_userinfo(json!({"sub":"one"}), info.clone()).unwrap(),
            info
        );
        let merged = merge_userinfo(
            json!({"sub":"one", "email_verified":true}),
            json!({"sub":"one","email":"b@example.org"}),
        )
        .unwrap();
        assert!(merged.get("email_verified").is_none());
    }
}
