//! Custom-provider ID-token verification.

use orbitid_core::AppState;
use serde_json::Value;

use super::OidcDiscovery;
use crate::config::OAuthProviderConfig;
use crate::error::callback_error;
use crate::jwt::{advertised_algorithms, IdTokenPolicy};

/// Verifies a custom provider's ID token. A failed check is final: falling back
/// to userinfo would let a forged token's claims be replaced by someone else's.
pub async fn verify_custom_id_token(
    state: &AppState,
    cfg: &OAuthProviderConfig,
    discovery: &OidcDiscovery,
    id_token: &str,
    nonce: Option<&str>,
) -> Result<Value, orbitid_core::OrbitError> {
    let Some(jwks_uri) = discovery.jwks_uri.as_deref() else {
        return Err(callback_error(
            "The identity provider has no JWKS to verify its ID token",
        ));
    };
    IdTokenPolicy {
        issuer: discovery.issuer.as_deref().unwrap_or_default(),
        audience: &cfg.client_id,
        nonce,
        leeway: 60,
    }
    .remote(
        Some(state),
        jwks_uri,
        id_token,
        &advertised_algorithms(discovery.id_token_signing_alg_values_supported.as_deref()),
    )
    .await
}
