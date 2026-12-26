//! RP-initiated logout (`GET|POST /oauth/end_session`), ported from
//! `modules/oidc/logout.ts`.

use axum::extract::State;
use axum::http::{header, HeaderMap, HeaderValue, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;
use serde::Deserialize;

use orbitid_core::http::OrbitJson;
use orbitid_core::models::SessionRow;
use orbitid_core::state::AppState;
use orbitid_identity::client_auth::{active_client_session, find_client};
use orbitid_identity::sessions::end_session;

use crate::services::oidc::issuer::issuer_for;
use crate::services::oidc::logout::{prepare_logout, LogoutInput};
use crate::services::oidc::shared::{HandlerResult, OAuthError};
use crate::web::{escape_html, html_response, query_map};

pub fn router() -> Router<AppState> {
    Router::new().route("/oauth/end_session", get(logout_get).post(logout_post))
}

#[derive(Debug, Default, Deserialize)]
#[allow(dead_code)] // schema parity: accepted and ignored, like the TypeScript schema.
struct LogoutParams {
    #[serde(default)]
    id_token_hint: Option<String>,
    #[serde(default)]
    client_id: Option<String>,
    #[serde(default)]
    post_logout_redirect_uri: Option<String>,
    #[serde(default)]
    state: Option<String>,
    #[serde(default)]
    logout_hint: Option<String>,
    #[serde(default)]
    ui_locales: Option<String>,
    decision: Option<String>,
    confirm_session: Option<String>,
}

async fn finish(
    state: &AppState,
    headers: &HeaderMap,
    params: LogoutParams,
) -> HandlerResult<Response> {
    let issuer = issuer_for(state, headers);
    let result = prepare_logout(
        state,
        LogoutInput {
            id_token_hint: params.id_token_hint,
            client_id: params.client_id,
            post_logout_redirect_uri: params.post_logout_redirect_uri.clone(),
            state: params.state.clone(),
            issuer: Some(issuer.clone()),
        },
    )
    .await?;
    let current = match find_client(state, headers).await? {
        Some(client) => active_client_session(state, &client).await?,
        None => None,
    };
    if let Some(session) = current {
        if let Some(decision) = params.decision {
            let origin = url::Url::parse(&issuer)
                .ok()
                .map(|url| url.origin().ascii_serialization());
            if origin.is_none()
                || headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()) != origin.as_deref()
                || params.confirm_session.as_deref() != Some(&session.id)
            {
                return Err(OAuthError::invalid_request("Invalid logout confirmation").into());
            }
            match decision.as_str() {
                "logout" => {
                    end_session(state, &session, "ended").await?;
                }
                "cancel" => {
                    return Ok(html_response(
                        "<!doctype html><title>Sign out cancelled</title><p>You are still signed in.</p>".into(),
                        StatusCode::OK,
                        &[("cache-control", "no-store")],
                    ));
                }
                _ => return Err(OAuthError::invalid_request("Invalid logout decision").into()),
            }
        } else if result.session_id.as_ref() == Some(&session.id)
            && result.subject.as_ref() == Some(&session.user_id)
        {
            end_session(state, &session, "ended").await?;
        } else {
            // A missing or different hint never selects another browser's
            // session. Do not copy ID tokens into the confirmation page.
            let mut fields = String::new();
            for (name, value) in [
                ("confirm_session", Some(session.id.as_str())),
                (
                    "client_id",
                    result
                        .application
                        .as_ref()
                        .map(|app| app.client_id.as_str()),
                ),
                (
                    "post_logout_redirect_uri",
                    params.post_logout_redirect_uri.as_deref(),
                ),
                ("state", params.state.as_deref()),
            ] {
                if let Some(value) = value {
                    fields.push_str(&format!(
                        r#"<input type="hidden" name="{name}" value="{}">"#,
                        escape_html(value)
                    ));
                }
            }
            let page = format!(
                r#"<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sign out</title><main><h1>Sign out of OrbitID?</h1>
<p>This will end your current session.</p>
<form method="post" action="end_session">{fields}
<button name="decision" value="logout">Sign out</button>
<button name="decision" value="cancel">Stay signed in</button></form></main></html>"#
            );
            // Chromium enforces form-action on the redirect after confirmation.
            let mut csp = String::from(
                "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
            );
            if let Ok(target) = url::Url::parse(&result.redirect_to) {
                if matches!(target.scheme(), "http" | "https") {
                    csp.push(' ');
                    csp.push_str(&target.origin().ascii_serialization());
                }
            }
            // The browser must send an Origin on confirmation without
            // forwarding a logout hint or state in the Referer URL.
            return Ok(html_response(
                page,
                StatusCode::OK,
                &[
                    ("cache-control", "no-store"),
                    ("referrer-policy", "strict-origin"),
                    ("content-security-policy", &csp),
                ],
            ));
        }
    } else if params.decision.is_some() || params.confirm_session.is_some() {
        // The browser session ended after the confirmation page was issued.
        return Err(OAuthError::invalid_request("Logout confirmation expired").into());
    } else {
        // Preserve signed RP logout for clients that do not send the OP cookie.
        if let (Some(id), Some(subject)) = (result.session_id, result.subject) {
            let session = sqlx::query_as::<_, SessionRow>(
                "SELECT * FROM sessions WHERE id = $1 AND user_id = $2",
            )
            .bind(id)
            .bind(subject)
            .fetch_optional(&state.pool)
            .await
            .map_err(orbitid_core::OrbitError::from)?;
            if let Some(session) = session {
                end_session(state, &session, "ended").await?;
            }
        }
    }
    let mut response = crate::web::redirect(&result.redirect_to);
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response.into_response())
}

async fn logout_get(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: Uri,
) -> HandlerResult<Response> {
    let query = query_map(uri.query());
    let get = |key: &str| query.get(key).cloned().filter(|value| !value.is_empty());
    finish(
        &state,
        &headers,
        LogoutParams {
            id_token_hint: get("id_token_hint"),
            client_id: get("client_id"),
            post_logout_redirect_uri: get("post_logout_redirect_uri"),
            state: get("state"),
            logout_hint: get("logout_hint"),
            ui_locales: get("ui_locales"),
            ..Default::default()
        },
    )
    .await
}

async fn logout_post(
    State(state): State<AppState>,
    headers: HeaderMap,
    OrbitJson(params): OrbitJson<LogoutParams>,
) -> HandlerResult<Response> {
    finish(&state, &headers, params).await
}
