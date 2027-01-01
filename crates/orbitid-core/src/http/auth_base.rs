//! Browser-facing endpoints must use the same mount as the initiating SDK.
use axum::http::{header, HeaderMap};
use url::Url;

use crate::AppState;

/// Persist the choice with the flow. Older flows used the public base.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AuthBase {
    Canonical,
    #[default]
    Public,
}

impl AuthBase {
    pub fn url(self, state: &AppState) -> &str {
        match self {
            Self::Canonical => state.base_url(),
            Self::Public => state.public_auth_base_url(),
        }
    }

    pub fn is_secure(self, state: &AppState, headers: &HeaderMap) -> bool {
        super::request_is_secure(headers, self.url(state), state.env.trust_proxy)
    }

    /// Headers and redirects are hints only. Never use a request-supplied host
    /// or path to construct a callback or scope a cookie.
    pub fn for_request(state: &AppState, headers: &HeaderMap, redirect: Option<&str>) -> Self {
        Self::select(
            state.base_url(),
            state.env.proxy_url.as_deref(),
            headers,
            redirect,
        )
    }

    fn select(
        canonical: &str,
        proxy: Option<&str>,
        headers: &HeaderMap,
        redirect: Option<&str>,
    ) -> Self {
        let Some(proxy) = proxy else {
            return Self::Canonical;
        };
        // SDK bootstrap may have neither Origin nor Referer. Older clients use the hints below.
        match headers.get("x-orbitid-proxy").map(|value| value.as_bytes()) {
            Some(b"0") => return Self::Canonical,
            Some(b"1") => return Self::Public,
            _ => {}
        }
        let (Ok(base), Ok(proxy)) = (Url::parse(canonical), Url::parse(proxy)) else {
            return Self::Public;
        };
        let origin = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok());
        let referer = headers.get(header::REFERER).and_then(|v| v.to_str().ok());
        let mut urls = [origin, referer, redirect]
            .into_iter()
            .flatten()
            .filter_map(|s| Url::parse(s).ok());
        let Some(source) = urls.next() else {
            return Self::Public;
        };
        if source.origin() != base.origin() {
            return Self::Public;
        }
        let prefix = proxy.path().trim_end_matches('/');
        if proxy.origin() == base.origin()
            && !prefix.is_empty()
            && std::iter::once(source).chain(urls).any(|url| {
                url.origin() == proxy.origin()
                    && url
                        .path()
                        .strip_prefix(prefix)
                        .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
            })
        {
            return Self::Public;
        }
        Self::Canonical
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const CANONICAL: &str = "http://auth.dev.test:4000";
    const PROXY: &str = "https://app.dev.test/__orbit";

    #[test]
    fn sdk_mount_takes_precedence_over_missing_or_conflicting_hints() {
        let mut headers = HeaderMap::new();
        let select = |headers: &HeaderMap| AuthBase::select(CANONICAL, Some(PROXY), headers, None);
        assert_eq!(select(&headers), AuthBase::Public);
        headers.insert("x-orbitid-proxy", "0".parse().unwrap());
        assert_eq!(select(&headers), AuthBase::Canonical);
        headers.insert(header::ORIGIN, "https://app.dev.test".parse().unwrap());
        assert_eq!(select(&headers), AuthBase::Canonical);
        headers.insert(header::ORIGIN, CANONICAL.parse().unwrap());
        headers.insert("x-orbitid-proxy", "1".parse().unwrap());
        assert_eq!(select(&headers), AuthBase::Public);
        assert_eq!(
            AuthBase::select(CANONICAL, None, &headers, None),
            AuthBase::Canonical
        );
        headers.insert("x-orbitid-proxy", "invalid".parse().unwrap());
        assert_eq!(select(&headers), AuthBase::Canonical);
    }
}
