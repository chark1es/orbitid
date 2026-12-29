//! Charge the source before extracting the body. Only known applications and
//! authenticated machines may allocate additional per-client counters.
use axum::extract::FromRequestParts;
use axum::http::{header, request::Parts};
use orbitid_core::{http::hit, AppState};

use super::{ip_of, Peer};
use crate::services::oidc::shared::{HandlerError, HandlerResult, OAuthError};

pub(super) struct Budget {
    endpoint: &'static str,
    client_limit: i64,
}

impl FromRequestParts<AppState> for Budget {
    type Rejection = HandlerError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> HandlerResult<Self> {
        let (endpoint, source_limit, client_limit) = match parts.uri.path() {
            "/oauth/authorize" => ("authorize", 120, 1200),
            // Confidential clients often refresh many sessions through one egress IP.
            "/oauth/token" => ("token", 600, 1200),
            "/oauth/introspect" => ("introspect", 600, 6000),
            "/oauth/revoke" => ("revoke", 120, 1200),
            "/oauth/m2m/token" => ("machine", 120, 1200),
            _ => return Err(OAuthError::invalid_request("Unknown OAuth endpoint").into()),
        };
        let Ok(peer) = Peer::from_request_parts(parts, state).await;
        let ip = ip_of(state, &parts.headers, peer);
        hit(
            state,
            &format!("oauth:{endpoint}:ip:{ip}"),
            source_limit,
            60_000,
        )
        .await?;
        if parts.headers.get_all(header::AUTHORIZATION).iter().count() > 1
            || parts
                .headers
                .get(header::AUTHORIZATION)
                .is_some_and(|v| v.to_str().is_err())
        {
            return Err(OAuthError::invalid_request("Invalid authorization header").into());
        }
        Ok(Self {
            endpoint,
            client_limit,
        })
    }
}

impl Budget {
    pub async fn client(&self, state: &AppState, id: &str) -> HandlerResult<()> {
        hit(
            state,
            &format!("oauth:{}:client:{id}", self.endpoint),
            self.client_limit,
            60_000,
        )
        .await?;
        Ok(())
    }
}
