use axum::http::HeaderMap;
use orbitid_core::error::{error_codes, OrbitError, Result};
use orbitid_core::http::AuthBase;
use orbitid_core::keys::cookies::CLIENT;
use orbitid_core::models::EnterpriseConnectionRow;
use orbitid_core::state::AppState;
use orbitid_identity::trusted_devices::read_trusted_device_token;

use crate::external::ExternalIdentityFlow;
use crate::util::{bounded_completion_redirect, safe_origin};

const ENTERPRISE_STATE_TTL_MS: i64 = 10 * 60 * 1000;

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub(super) struct EnterpriseFlow {
    pub(super) auth_base: AuthBase,
    pub(super) kind: String,
    pub(super) client_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) owner_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) user_id: Option<String>,
    pub(super) redirect_url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) action_complete_redirect_url: Option<String>,
    pub(super) connection_id: String,
    pub(super) issuer: Option<String>,
    pub(super) require_iss: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) browser_hash: Option<String>,
}

pub(super) async fn create_enterprise_state(
    state: &AppState,
    provider: &str,
    flow: &EnterpriseFlow,
    code_verifier: Option<&str>,
    nonce: Option<&str>,
) -> Result<String> {
    let value = orbitid_core::crypto::random_token(24);
    sqlx::query(
        "INSERT INTO oauth_states (state, provider, code_verifier, nonce, flow, expires_at) \
         VALUES ($1,$2,$3,$4,$5,$6)",
    )
    .bind(&value)
    .bind(provider)
    .bind(code_verifier)
    .bind(nonce)
    .bind(sqlx::types::Json(
        serde_json::to_value(flow).unwrap_or_default(),
    ))
    .bind(orbitid_core::http::now() + ENTERPRISE_STATE_TTL_MS)
    .execute(&state.pool)
    .await?;
    Ok(value)
}

pub(super) struct TakenState {
    pub(super) flow: EnterpriseFlow,
    pub(super) code_verifier: Option<String>,
    pub(super) nonce: Option<String>,
}

pub(super) async fn take_enterprise_state(
    state: &AppState,
    value: &str,
    provider: &str,
) -> Result<Option<TakenState>> {
    if value.is_empty() {
        return Ok(None);
    }
    let row = sqlx::query_as::<_, orbitid_core::models::OauthStateRow>(
        "DELETE FROM oauth_states WHERE state = $1 AND provider = $2 AND expires_at > $3 \
         RETURNING state, provider, code_verifier, nonce, flow, expires_at",
    )
    .bind(value)
    .bind(provider)
    .bind(orbitid_core::http::now())
    .fetch_optional(&state.pool)
    .await?;
    Ok(row.map(|row| TakenState {
        flow: serde_json::from_value(row.flow.0).unwrap_or_default(),
        code_verifier: row.code_verifier,
        nonce: row.nonce,
    }))
}

pub(super) async fn enterprise_state_base(
    state: &AppState,
    value: &str,
    provider: &str,
) -> Result<AuthBase> {
    let flow = sqlx::query_scalar::<_, sqlx::types::Json<EnterpriseFlow>>(
        "SELECT flow FROM oauth_states WHERE state = $1 AND provider = $2 AND expires_at > $3",
    )
    .bind(value)
    .bind(provider)
    .bind(orbitid_core::http::now())
    .fetch_optional(&state.pool)
    .await?;
    flow.map(|flow| flow.auth_base).ok_or_else(|| {
        enterprise_error(
            error_codes::VERIFICATION_FAILED,
            "Enterprise SSO state is invalid or expired",
        )
    })
}

pub(super) fn assert_allowed_redirect_url(
    state: &AppState,
    url: &str,
    param: &str,
) -> Result<String> {
    let parsed = url::Url::parse(url).map_err(|_| {
        OrbitError::unprocessable(
            error_codes::FORM_PARAM_FORMAT_INVALID,
            format!("{param} is not a valid URL"),
        )
        .with_meta(serde_json::json!({ "param_name": param }))
    })?;
    let settings = state.settings.get();
    let app = &settings.application;
    let origin = parsed.origin().ascii_serialization();
    // The server's own origin too, as `validate_redirect_url` has it: an invitee
    // comes back to the invitation link on it.
    let allowed = [&app.home_url, &state.env.base_url]
        .into_iter()
        .chain(state.env.proxy_url.iter())
        .chain(app.allowed_origins.iter())
        .chain(app.allowed_redirect_origins.iter())
        .filter_map(|value| safe_origin(value))
        .any(|candidate| candidate == origin);
    let dev_localhost = app.development_mode && crate::util::is_dev_localhost(&origin);
    if !allowed && !dev_localhost {
        return Err(OrbitError::unprocessable(
            error_codes::FORM_PARAM_VALUE_INVALID,
            format!("{param} origin is not allowed"),
        )
        .with_meta(serde_json::json!({ "param_name": param })));
    }
    Ok(url.to_string())
}

pub(super) async fn flow_from_query(
    state: &AppState,
    headers: &HeaderMap,
    query: &std::collections::HashMap<String, String>,
    connection: &EnterpriseConnectionRow,
) -> Result<(EnterpriseFlow, String)> {
    let token = orbitid_core::http::cookies::get_cookie(headers, CLIENT);
    let client = match token {
        Some(token) => {
            sqlx::query_as::<_, orbitid_core::models::ClientRow>(
                "SELECT * FROM clients WHERE token_hash = $1",
            )
            .bind(orbitid_core::crypto::sha256(token))
            .fetch_optional(&state.pool)
            .await?
        }
        None => None,
    };
    let client = match client {
        Some(client) => client,
        None => {
            return Err(OrbitError::unprocessable(
                error_codes::CLIENT_STATE_INVALID,
                "This browser has no sign-in in progress",
            )
            .with_meta(serde_json::json!({ "param_name": "client_id" })))
        }
    };
    if let Some(requested) = query.get("client_id") {
        if requested != &client.id {
            return Err(OrbitError::unprocessable(
                error_codes::CLIENT_STATE_INVALID,
                "This browser has no sign-in in progress",
            )
            .with_meta(serde_json::json!({ "param_name": "client_id" })));
        }
    }
    let home = state.settings.get().application.home_url.clone();
    let redirect = query.get("redirect_url").cloned().unwrap_or(home);
    let redirect = assert_allowed_redirect_url(state, &redirect, "redirect_url")?;
    let action_complete =
        bounded_completion_redirect(query.get("action_complete_redirect_url").cloned())?;
    let action_complete = match action_complete.as_deref() {
        Some(value) => Some(assert_allowed_redirect_url(
            state,
            value,
            "action_complete_redirect_url",
        )?),
        None => None,
    };
    let (nonce, browser_hash) = orbitid_federation::bind_browser();
    Ok((
        EnterpriseFlow {
            auth_base: match query.get("auth_base").map(String::as_str) {
                Some("canonical") => AuthBase::Canonical,
                Some("public") => AuthBase::Public,
                _ => AuthBase::for_request(
                    state,
                    headers,
                    query.get("redirect_url").map(String::as_str),
                ),
            },
            kind: if query.get("action").map(String::as_str) == Some("sign_up") {
                "sign_up".into()
            } else {
                "sign_in".into()
            },
            client_id: client.id,
            owner_id: None,
            user_id: None,
            redirect_url: redirect,
            action_complete_redirect_url: action_complete,
            connection_id: connection.id.clone(),
            issuer: None,
            require_iss: false,
            browser_hash: Some(browser_hash),
        },
        nonce,
    ))
}

pub(super) fn identity_flow(flow: &EnterpriseFlow, headers: &HeaderMap) -> ExternalIdentityFlow {
    ExternalIdentityFlow {
        client_id: flow.client_id.clone(),
        kind: flow.kind.clone(),
        owner_id: flow.owner_id.clone(),
        user_id: flow.user_id.clone(),
        redirect_url: flow.redirect_url.clone(),
        action_complete_redirect_url: flow.action_complete_redirect_url.clone(),
        trusted_device_token: read_trusted_device_token(headers),
    }
}

pub(super) fn enterprise_error(code: &str, message: &str) -> OrbitError {
    OrbitError::bad_request(code, message)
}
