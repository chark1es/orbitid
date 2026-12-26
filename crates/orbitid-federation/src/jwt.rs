//! Minimal JWT/JWKS verification for identity-provider ID tokens.
//!
//! Mirrors the `jose` calls the TypeScript server makes: verify against a remote
//! JWKS, pin the accepted algorithms (RS256/ES256/PS256/EdDSA), check issuer,
//! audience, expiry and — when one was sent — the nonce. Key sets are cached for
//! five minutes because they are safely re-fetchable data.

use std::collections::HashMap;
use std::sync::{OnceLock, RwLock};
use std::time::{Duration, Instant};

use jsonwebtoken::errors::ErrorKind;
use jsonwebtoken::jwk::{Jwk, JwkSet, KeyOperations, PublicKeyUse};
use jsonwebtoken::{decode, Algorithm, DecodingKey, Header, Validation};
use orbitid_core::error::{error_codes, OrbitError};
use orbitid_core::safe_fetch::{safe_fetch, SafeFetchOptions};
use orbitid_core::AppState;
use serde_json::Value;
use url::Url;

use crate::error::callback_error;

/// The algorithms OrbitID accepts for provider ID tokens. Pinning these blocks
/// the "alg confusion" attack where an RSA public key is used as an HMAC secret.
pub const ACCEPTED_ALGORITHMS: [Algorithm; 4] = [
    Algorithm::RS256,
    Algorithm::ES256,
    Algorithm::PS256,
    Algorithm::EdDSA,
];

/// Metadata may narrow the local allowlist but cannot add algorithms.
pub(crate) fn advertised_algorithms(methods: Option<&[String]>) -> Vec<Algorithm> {
    ACCEPTED_ALGORITHMS
        .into_iter()
        .filter(|alg| methods.is_none_or(|list| list.contains(&format!("{alg:?}"))))
        .collect()
}

/// `jose`'s `decodeJwt`: base64url payload decoded without verifying anything.
pub fn decode_claims(token: &str) -> Result<Value, OrbitError> {
    let payload = token
        .split('.')
        .nth(1)
        .ok_or_else(|| callback_error("Identity provider returned a malformed ID token"))?;
    let bytes = base64::Engine::decode(
        &base64::engine::general_purpose::URL_SAFE_NO_PAD,
        payload.trim_end_matches('='),
    )
    .map_err(|_| callback_error("Identity provider returned a malformed ID token"))?;
    serde_json::from_slice(&bytes)
        .map_err(|_| callback_error("Identity provider returned a malformed ID token"))
}

#[derive(Clone)]
struct CachedJwks {
    set: JwkSet,
    expires_at: Instant,
}

fn cache() -> &'static RwLock<HashMap<String, CachedJwks>> {
    static CACHE: OnceLock<RwLock<HashMap<String, CachedJwks>>> = OnceLock::new();
    CACHE.get_or_init(|| RwLock::new(HashMap::new()))
}

/// Forgets cached key sets (tests change providers between cases).
pub fn reset_jwks_cache() {
    if let Ok(mut guard) = cache().write() {
        guard.clear();
    }
}

fn cache_ttl() -> Duration {
    Duration::from_secs(5 * 60)
}

fn cached_jwks(uri: &str) -> Option<JwkSet> {
    let guard = cache().read().ok()?;
    guard
        .get(uri)
        .filter(|entry| entry.expires_at > Instant::now())
        .map(|entry| entry.set.clone())
}

/// Loads a provider's JWKS through the SSRF guard. `force_refresh` bypasses the
/// cache once, which is what the adapters do after a signature failure to survive
/// a normal key rotation.
pub async fn remote_jwks(
    state: Option<&AppState>,
    uri: &str,
    force_refresh: bool,
) -> Result<JwkSet, OrbitError> {
    if !force_refresh {
        if let Some(cached) = cached_jwks(uri) {
            return Ok(cached);
        }
    }
    let host = Url::parse(uri)
        .ok()
        .and_then(|url| url.host_str().map(str::to_string))
        .unwrap_or_else(|| "the identity provider".to_string());
    let response = safe_fetch(
        state,
        uri,
        SafeFetchOptions {
            timeout_ms: Some(5_000),
            max_bytes: Some(256 * 1024),
            headers: orbitid_core::safe_fetch::headers(&[("accept", "application/json")]),
            ..SafeFetchOptions::default()
        },
    )
    .await?;
    if !response.ok() {
        return Err(OrbitError::bad_request(
            error_codes::FORM_PARAM_FORMAT_INVALID,
            format!(
                "Could not load the key set from {host} ({})",
                response.status
            ),
        ));
    }
    // RFC 7517 §5: an unrelated key type must not disable usable keys.
    #[derive(serde::Deserialize)]
    struct Document {
        keys: Vec<Value>,
    }
    let doc: Document = serde_json::from_str(&response.body)
        .map_err(|_| callback_error("Invalid identity provider key set"))?;
    let set = JwkSet {
        keys: doc
            .keys
            .into_iter()
            .filter_map(|v| serde_json::from_value(v).ok())
            .collect(),
    };
    if set.keys.is_empty() {
        return Err(OrbitError::bad_request(
            error_codes::FORM_PARAM_FORMAT_INVALID,
            format!("The key set at {host} has no keys"),
        ));
    }
    if let Ok(mut guard) = cache().write() {
        guard.insert(
            uri.to_string(),
            CachedJwks {
                set: set.clone(),
                expires_at: Instant::now() + cache_ttl(),
            },
        );
    }
    Ok(set)
}

fn header_of(token: &str) -> Result<Header, OrbitError> {
    jsonwebtoken::decode_header(token).map_err(|_| {
        callback_error("The identity provider returned an ID token that could not be verified")
    })
}

/// OIDC Core §3.1.3.7. No additional audience is trusted by the client
/// configuration. A one-element array and a string are equivalent.
pub(crate) struct IdTokenPolicy<'a> {
    pub issuer: &'a str,
    pub audience: &'a str,
    pub leeway: u64,
    pub nonce: Option<&'a str>,
}

enum Failure {
    Key,
    Claims,
    Nonce,
}

impl Failure {
    fn error(self) -> OrbitError {
        callback_error(match self {
            Self::Nonce => "The identity provider returned an ID token whose nonce did not match",
            _ => "The identity provider returned an ID token that could not be verified",
        })
    }
}

impl IdTokenPolicy<'_> {
    fn decode(&self, token: &str, key: &DecodingKey, alg: Algorithm) -> Result<Value, Failure> {
        let mut validation = Validation::new(alg);
        validation.set_required_spec_claims(&["iss", "aud", "sub", "exp"]);
        validation.set_issuer(&[self.issuer]);
        validation.set_audience(&[self.audience]);
        validation.leeway = self.leeway;
        validation.validate_nbf = true;
        let claims = decode::<Value>(token, key, &validation)
            .map_err(|e| match e.kind() {
                ErrorKind::InvalidSignature | ErrorKind::InvalidAlgorithm => Failure::Key,
                _ => Failure::Claims,
            })?
            .claims;

        // jsonwebtoken accepts issuer arrays and any matching audience. OIDC
        // also requires iat, a nonempty subject and a strict expiration bound.
        let now = (crate::http::now_ms() / 1000) as f64;
        let skew = self.leeway as f64;
        let aud = match &claims["aud"] {
            Value::Array(values) if values.len() == 1 => values[0].as_str(),
            value => value.as_str(),
        };
        if self.issuer.is_empty()
            || self.audience.is_empty()
            || claims["iss"].as_str() != Some(self.issuer)
            || claims["sub"]
                .as_str()
                .is_none_or(|s| s.is_empty() || s.len() > 255 || !s.is_ascii())
            || aud != Some(self.audience)
            || claims
                .get("azp")
                .is_some_and(|v| v.as_str() != Some(self.audience))
            || claims["iat"].as_f64().is_none_or(|iat| iat > now + skew)
            || claims["exp"].as_f64().is_none_or(|exp| exp <= now - skew)
            || claims.get("nbf").is_some_and(|v| !v.is_number())
        {
            return Err(Failure::Claims);
        }
        if self
            .nonce
            .is_some_and(|nonce| nonce.is_empty() || claims["nonce"].as_str() != Some(nonce))
        {
            return Err(Failure::Nonce);
        }
        Ok(claims)
    }

    fn verify(&self, set: &JwkSet, token: &str, header: &Header) -> Result<Value, Failure> {
        for jwk in set.keys.iter().filter(|key| signing_key(key, header)) {
            let Ok(key) = DecodingKey::from_jwk(jwk) else {
                continue;
            };
            match self.decode(token, &key, header.alg) {
                Err(Failure::Key) => continue,
                result => return result,
            }
        }
        Err(Failure::Key)
    }

    /// Retry once on a key miss or signature mismatch with a cached set.
    /// Claim failures never cause a second network request.
    pub(crate) async fn remote(
        &self,
        state: Option<&AppState>,
        uri: &str,
        token: &str,
        algorithms: &[Algorithm],
    ) -> Result<Value, OrbitError> {
        let header = header_of(token)?;
        if !ACCEPTED_ALGORITHMS.contains(&header.alg) || !algorithms.contains(&header.alg) {
            return Err(Failure::Claims.error());
        }
        if let Some(set) = cached_jwks(uri) {
            match self.verify(&set, token, &header) {
                Err(Failure::Key) => (),
                result => return result.map_err(Failure::error),
            }
        }
        let set = remote_jwks(state, uri, true)
            .await
            .map_err(|_| Failure::Key.error())?;
        self.verify(&set, token, &header).map_err(Failure::error)
    }

    /// LINE web login uses a client-specific symmetric key, never a JWKS key.
    pub(crate) fn line_web(&self, token: &str, secret: &str) -> Result<Value, OrbitError> {
        if secret.is_empty() {
            return Err(Failure::Key.error());
        }
        self.decode(
            token,
            &DecodingKey::from_secret(secret.as_bytes()),
            Algorithm::HS256,
        )
        .map_err(Failure::error)
    }
}

fn signing_key(jwk: &Jwk, header: &Header) -> bool {
    let common = &jwk.common;
    header
        .kid
        .as_ref()
        .is_none_or(|kid| common.key_id.as_ref() == Some(kid))
        && matches!(common.public_key_use, None | Some(PublicKeyUse::Signature))
        && common
            .key_operations
            .as_ref()
            .is_none_or(|ops| ops.contains(&KeyOperations::Verify))
        && common
            .key_algorithm
            .is_none_or(|alg| alg.to_string() == format!("{:?}", header.alg))
}

/// Verify against a caller-supplied set, without fetching keys.
pub fn verify_id_token(
    set: &JwkSet,
    token: &str,
    issuer: Option<&str>,
    audience: &str,
    leeway_seconds: u64,
    nonce: Option<&str>,
) -> Result<Value, OrbitError> {
    let header = header_of(token)?;
    if !ACCEPTED_ALGORITHMS.contains(&header.alg) {
        return Err(Failure::Claims.error());
    }
    IdTokenPolicy {
        issuer: issuer.unwrap_or_default(),
        audience,
        leeway: leeway_seconds,
        nonce,
    }
    .verify(set, token, &header)
    .map_err(Failure::error)
}

/// Signs an ES256 JWT with a PKCS#8 (`.p8`) private key. Used for Apple's client secret.
pub fn sign_es256_pem(
    claims: &Value,
    kid: &str,
    private_key_pem: &str,
) -> Result<String, jsonwebtoken::errors::Error> {
    let mut header = Header::new(Algorithm::ES256);
    header.kid = Some(kid.to_string());
    header.typ = Some("JWT".to_string());
    let key = jsonwebtoken::EncodingKey::from_ec_pem(private_key_pem.as_bytes())?;
    jsonwebtoken::encode(&header, claims, &key)
}

#[cfg(test)]
mod tests;
