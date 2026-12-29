use orbitid_core::error::{error_codes, OrbitError};
use serde_json::json;

use super::{ApplicationRow, UpdateApplicationInput};

pub(crate) fn unprocessable(param: &str, message: &str) -> OrbitError {
    OrbitError::unprocessable(error_codes::FORM_PARAM_VALUE_INVALID, message)
        .with_meta(json!({ "param_name": param }))
}

// RFC 8252 §7.1 private-use schemes are based on a reversed domain
// controlled by the app publisher. Ownership is checked at registration by the operator.
pub(crate) fn check_application_type(
    kind: &str,
    redirects: &[String],
    logout: &[String],
) -> Result<(), OrbitError> {
    if !matches!(kind, "native" | "web") {
        return Err(unprocessable("application_type", "Expected web or native"));
    }
    for (param, values) in [
        ("redirect_uris", redirects),
        ("post_logout_redirect_uris", logout),
    ] {
        for value in values {
            let Ok(url) = url::Url::parse(value) else {
                return Err(unprocessable(param, "Invalid redirect URI"));
            };
            let scheme = url.scheme();
            if matches!(scheme, "https" | "http") {
                continue;
            }
            if kind != "native"
                || !scheme.contains('.')
                || !scheme.split('.').all(|label| {
                    !label.is_empty()
                        && label.len() <= 63
                        && !label.starts_with('-')
                        && !label.ends_with('-')
                        && label
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
                })
                || url.has_authority()
                || !url.path().starts_with('/')
            {
                return Err(unprocessable(
                    param,
                    "Use a web URL or a native redirect such as com.example.app:/callback",
                ));
            }
        }
    }
    Ok(())
}

/// Check the final redirect policy against the registration locked for this update.
pub(super) fn validate_policy_update(
    row: &ApplicationRow,
    patch: &UpdateApplicationInput,
) -> Result<(), OrbitError> {
    if patch.userinfo_requires_openid == Some(false) && row.userinfo_requires_openid {
        return Err(unprocessable(
            "userinfo_requires_openid",
            "UserInfo scope enforcement cannot be disabled",
        ));
    }
    if patch.application_type.is_some()
        || patch.redirect_uris.is_some()
        || patch.post_logout_redirect_uris.is_some()
    {
        if let Some(kind) = patch
            .application_type
            .as_deref()
            .or(row.application_type.as_deref())
        {
            check_application_type(
                kind,
                patch
                    .redirect_uris
                    .as_deref()
                    .unwrap_or(&row.redirect_uris.0),
                patch
                    .post_logout_redirect_uris
                    .as_deref()
                    .unwrap_or(&row.post_logout_redirect_uris.0),
            )?;
        } else {
            // Edits to a grandfathered registration still validate newly added destinations.
            for (values, previous) in [
                (patch.redirect_uris.as_ref(), &row.redirect_uris.0),
                (
                    patch.post_logout_redirect_uris.as_ref(),
                    &row.post_logout_redirect_uris.0,
                ),
            ] {
                for uri in values
                    .into_iter()
                    .flatten()
                    .filter(|v| !previous.contains(v))
                {
                    check_application_type("web", std::slice::from_ref(uri), &[])?;
                }
            }
        }
    }
    Ok(())
}
