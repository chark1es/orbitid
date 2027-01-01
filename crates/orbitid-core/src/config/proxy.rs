use super::ConfigError;

/// The path is also used verbatim in a Set-Cookie Path attribute.
pub(super) fn parse(raw: String) -> Result<String, ConfigError> {
    let invalid = || {
        ConfigError::new(concat!(
            "ORBITID_PROXY_URL must be an absolute HTTP(S) URL without credentials, ",
            "query, fragment or semicolons in the path."
        ))
    };
    let (scheme, rest) = raw.split_once("://").ok_or_else(invalid)?;
    let authority = rest.split('/').next().unwrap_or_default();
    if authority.is_empty()
        || authority.contains('@')
        || raw.contains('\\')
        || raw.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err(invalid());
    }
    let url = url::Url::parse(&raw).map_err(|_| invalid())?;
    if !matches!(url.scheme(), "http" | "https")
        || !scheme.eq_ignore_ascii_case(url.scheme())
        || !url.has_host()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.path().contains(';')
    {
        return Err(invalid());
    }
    Ok(url.as_str().trim_end_matches('/').to_owned())
}
