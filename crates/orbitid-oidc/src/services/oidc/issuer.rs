//! Public origin used as the OIDC `issuer` and as the base of every advertised
//! endpoint, ported from `services/oidc/issuer.ts`.
//!
//! `ORBITID_BASE_URL` (env.base_url) is the stable, canonical answer and wins
//! everywhere. Only when the operator did not set it *and* explicitly trusts a
//! reverse proxy do we read the forwarded scheme and host.

use axum::http::HeaderMap;
use url::Url;

use orbitid_core::state::AppState;

fn first_value(headers: &HeaderMap, name: &str) -> String {
    headers
        .get(name)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .split(',')
        .next()
        .unwrap_or("")
        .trim()
        .to_string()
}

fn strip_slash(value: &str) -> String {
    value.trim_end_matches('/').to_string()
}

/// Absolute public origin, never with a trailing slash.
pub fn issuer_for(state: &AppState, headers: &HeaderMap) -> String {
    let env = &state.env;
    if env.base_url_explicit || env.trust_proxy < 1 {
        return strip_slash(&env.base_url);
    }
    let proto = first_value(headers, "x-forwarded-proto").to_ascii_lowercase();
    let host = first_value(headers, "x-forwarded-host");
    if (proto != "https" && proto != "http") || host.is_empty() {
        return strip_slash(&env.base_url);
    }
    let port = first_value(headers, "x-forwarded-port");
    let has_port = host
        .rsplit_once(':')
        .map(|(_, port)| port.chars().all(|c| c.is_ascii_digit()) && !port.is_empty())
        .unwrap_or(false);
    let authority = if has_port || port.is_empty() {
        host
    } else {
        format!("{host}:{port}")
    };
    match Url::parse(&format!("{proto}://{authority}")) {
        // Reject credentials, paths or query strings smuggled into the forwarded host.
        Ok(url)
            if url.username().is_empty()
                && url.password().is_none()
                && url.path() == "/"
                && url.query().is_none()
                && url.fragment().is_none() =>
        {
            url.origin().ascii_serialization()
        }
        _ => strip_slash(&env.base_url),
    }
}

/// Builds an absolute URL below the public issuer, appending non-empty params.
pub fn issuer_url(
    state: &AppState,
    headers: &HeaderMap,
    path: &str,
    params: &[(&str, Option<&str>)],
) -> String {
    let base = format!("{}{}", issuer_for(state, headers), path);
    crate::web::url_with(&base, params)
}

/// True when the loopback redirect URI matches on scheme/host/path and only the
/// port differs (RFC 8252 §7.3).
pub fn loopback_redirect_match(registered: &str, requested: &str) -> bool {
    // Compare raw strings except for a decimal port. URL normalization
    // would also erase differences such as dot segments and escaped hosts.
    fn parts(uri: &str, allow_port: bool) -> Option<(&str, &str)> {
        let rest = uri.strip_prefix("http://")?;
        let host = ["localhost", "127.0.0.1", "[::1]"]
            .into_iter()
            .find(|h| rest.starts_with(h))?;
        let suffix = &rest[host.len()..];
        let boundary = suffix.find(['/', '?']).unwrap_or(suffix.len());
        let (port, path) = suffix.split_at(boundary);
        if !port.is_empty() {
            if !allow_port {
                return None;
            }
            let digits = port.strip_prefix(':')?;
            if !digits.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            digits.parse::<u16>().ok()?;
        }
        (!path.contains('#')).then_some((host, path))
    }
    parts(registered, false).is_some_and(|expected| parts(requested, true) == Some(expected))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loopback_accepts_another_port_only() {
        assert!(!loopback_redirect_match(
            "http://127.0.0.1:8000/callback",
            "http://127.0.0.1:8001/callback"
        ));
        for uri in [
            "http://127.0.0.1:77/callback#x",
            "http://user@127.0.0.1/callback",
            "http://127.0.0.1:88/a/../callback",
            "http://127.1/callback",
        ] {
            assert!(!loopback_redirect_match("http://127.0.0.1/callback", uri));
        }
        assert!(loopback_redirect_match(
            "http://127.0.0.1/callback",
            "http://127.0.0.1:53121/callback"
        ));
        assert!(!loopback_redirect_match(
            "http://127.0.0.1/callback",
            "http://localhost:53121/callback"
        ));
        assert!(!loopback_redirect_match(
            "http://127.0.0.1/callback",
            "http://127.0.0.1:53121/other"
        ));
        assert!(!loopback_redirect_match(
            "https://127.0.0.1/callback",
            "https://127.0.0.1:53121/callback"
        ));
    }
}
