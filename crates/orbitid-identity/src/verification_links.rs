//! Verification magic-link URL construction.

/// `<baseUrl>/v1/verify?token=…`.
pub fn magic_link_url(base: &str, token: &str, params: &[(&str, Option<&str>)]) -> String {
    let mut url = match url::Url::parse(&format!("{base}/v1/verify")) {
        Ok(url) => url,
        Err(_) => return format!("{base}/v1/verify?token={token}"),
    };
    url.query_pairs_mut().append_pair("token", token);
    for (key, value) in params {
        if let Some(value) = value {
            url.query_pairs_mut().append_pair(key, value);
        }
    }
    url.to_string()
}
