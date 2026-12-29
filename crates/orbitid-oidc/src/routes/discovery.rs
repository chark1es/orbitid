//! OpenID discovery, JWKS and authorize routes, ported from
//! `modules/oidc/discovery.ts`.

use axum::extract::State;
use axum::http::{HeaderMap, StatusCode, Uri};
use axum::response::Response;
use axum::routing::get;
use axum::Router;
use serde_json::json;

use orbitid_core::state::AppState;
use orbitid_identity::machine_auth::resolve_caller;
use orbitid_identity::users::get_user_by_identifier;

use crate::services::oidc::applications::{
    assert_redirect_uri, assert_scopes_allowed, get_application_by_client_id,
};
use crate::services::oidc::claims::session_auth_time;
use crate::services::oidc::issuer::issuer_for;
use crate::services::oidc::shared::{parse_scopes, HandlerResult};
use crate::services::oidc::tokens::{has_consent, issue_authorization_code};
use crate::web::query_map;

use super::{
    authorize_response, consent_url, current_url, json_response, sign_in_return_url, sign_in_url,
    ResponseMode,
};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/oauth/authorize", get(authorize).post(authorize_post))
        .route("/oauth/consent_info", get(super::consent::consent_info))
        .route(
            "/oauth/consent",
            axum::routing::post(super::consent::consent),
        )
}

pub(crate) fn query_value(
    query: &std::collections::HashMap<String, String>,
    key: &str,
) -> Option<String> {
    query.get(key).cloned()
}

/// Builds the sign-in URL for this authorize request, optionally adding
/// `login_hint` / `prompt=select_account` (`set`, never append).
///
/// `fresh` adds `fresh=1` when the request needs a new sign-in although the
/// browser may already have a session (`prompt=login`/`select_account`,
/// `max_age`, a hint for another account). The return URL drops the reason,
/// so this is the sign-in page's only way to tell that an existing session,
/// or one paused at MFA enrolment, must not be reused.
fn sign_in_target(
    state: &AppState,
    headers: &HeaderMap,
    uri: &Uri,
    login_hint: Option<&str>,
    select_account: bool,
    fresh: bool,
) -> String {
    let base = sign_in_url(state, &sign_in_return_url(state, headers, uri));
    let Ok(mut url) = url::Url::parse(&base) else {
        return base;
    };
    if let Some(hint) = login_hint.filter(|value| !value.is_empty()) {
        url.query_pairs_mut().append_pair("login_hint", hint);
        // `set` semantics: drop an earlier duplicate.
        let retained: Vec<(String, String)> = url
            .query_pairs()
            .filter(|(key, _)| key != "login_hint")
            .map(|(key, value)| (key.into_owned(), value.into_owned()))
            .collect();
        url.set_query(None);
        {
            let mut pairs = url.query_pairs_mut();
            for (key, value) in retained {
                pairs.append_pair(&key, &value);
            }
            pairs.append_pair("login_hint", hint);
        }
    }
    if select_account {
        url.query_pairs_mut()
            .append_pair("prompt", "select_account");
    }
    if fresh {
        url.query_pairs_mut().append_pair("fresh", "1");
    }
    url.to_string()
}

fn authorize_failure(
    redirect_uri: &str,
    error: &str,
    description: &str,
    state: Option<&str>,
    mode: ResponseMode,
    issuer: &str,
) -> Response {
    authorize_response(
        redirect_uri,
        &[
            ("error", Some(error)),
            ("error_description", Some(description)),
            ("state", state),
            ("iss", Some(issuer)),
        ],
        mode,
    )
}

fn invalid_request_response(description: &str) -> Response {
    json_response(
        StatusCode::BAD_REQUEST,
        json!({ "error": "invalid_request", "error_description": description }),
    )
}

/// Carry POST parameters through the same login and consent return paths
/// as a GET. Only form-encoded requests are defined by OIDC Core §3.1.2.1.
async fn authorize_post(
    budget: super::budget::Budget,
    state: State<AppState>,
    headers: HeaderMap,
    uri: Uri,
    axum::Form(params): axum::Form<Vec<(String, String)>>,
) -> HandlerResult<Response> {
    let encoded = {
        let mut query = url::form_urlencoded::Serializer::new(String::new());
        query.extend_pairs(url::form_urlencoded::parse(
            uri.query().unwrap_or_default().as_bytes(),
        ));
        query.extend_pairs(params);
        query.finish()
    };
    let Ok(uri) = format!("/oauth/authorize?{encoded}").parse() else {
        return Ok(invalid_request_response("Invalid authorization parameters"));
    };
    authorize(budget, state, headers, uri).await
}

async fn authorize(
    budget: super::budget::Budget,
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: Uri,
) -> HandlerResult<Response> {
    let query = query_map(uri.query());
    if url::form_urlencoded::parse(uri.query().unwrap_or_default().as_bytes()).count()
        != query.len()
    {
        return Ok(invalid_request_response(
            "Duplicate authorization parameter",
        ));
    }
    let get = |key: &str| query_value(&query, key);
    let issuer = issuer_for(&state, &headers);
    let app_row =
        match get_application_by_client_id(&state, &get("client_id").unwrap_or_default()).await? {
            Some(row) => row,
            None => return Ok(invalid_request_response("Unknown client_id")),
        };

    budget.client(&state, &app_row.id).await?;
    let redirect_uri = match assert_redirect_uri(&app_row, get("redirect_uri").as_deref()) {
        Ok(uri) => uri,
        // Never redirect to an unregistered URI: the error is returned to the caller.
        Err(error) => return Ok(json_response(StatusCode::BAD_REQUEST, error_body(&error))),
    };

    let response_mode = ResponseMode::parse(get("response_mode").as_deref(), &redirect_uri)?;
    let state_param = get("state");
    let fail = |error: &str, description: &str| {
        authorize_failure(
            &redirect_uri,
            error,
            description,
            state_param.as_deref(),
            response_mode,
            &issuer,
        )
    };

    // A signed-in non-member of an organization's application is refused before
    // any further validation, so the answer does not reveal the application's
    // scopes or PKCE policy to them. Requests that may still switch accounts
    // (`prompt=login`/`select_account`, or a `login_hint` naming a different
    // existing account) are checked after sign-in instead, below; a hint that
    // names the caller or no one cannot switch accounts and gets no exception.
    let caller = resolve_caller(&state, &headers).await?;
    let caller_id = caller.as_ref().and_then(|caller| caller.user_id.clone());
    let prompts_switch = get("prompt").is_some_and(|prompt| {
        prompt
            .split_whitespace()
            .any(|value| value == "login" || value == "select_account")
    });
    // Resolved once for a signed-in caller and reused by the hint check below.
    let hinted_user = match (
        caller_id.as_deref(),
        get("login_hint").filter(|hint| !hint.is_empty()),
    ) {
        (Some(_), Some(hint)) => get_user_by_identifier(&state, &hint)
            .await?
            .map(|(hinted, _)| hinted),
        _ => None,
    };
    let hint_switches = match (caller_id.as_deref(), hinted_user.as_ref()) {
        (Some(caller_id), Some(hinted)) => hinted.id != caller_id,
        _ => false,
    };
    let may_switch_account = prompts_switch || hint_switches;
    if let Some(user_id) = caller
        .as_ref()
        .and_then(|caller| caller.user_id.as_deref())
        .filter(|_| !may_switch_account)
    {
        if !orbitid_identity::app_access::user_may_use_application(
            &state.pool,
            &app_row.id,
            app_row.organization_id.as_deref(),
            user_id,
        )
        .await?
        {
            return Ok(fail(
                "access_denied",
                "The user is not allowed to use this application",
            ));
        }
    }

    if query.contains_key("request") {
        return Ok(fail(
            "request_not_supported",
            "Request objects are not supported",
        ));
    }
    if query.contains_key("request_uri") {
        return Ok(fail(
            "request_uri_not_supported",
            "Request URIs are not supported",
        ));
    }
    if get("response_type").is_none_or(|value| value.is_empty()) {
        return Ok(fail("invalid_request", "response_type is required"));
    }
    if get("response_type").unwrap_or_default() != "code" {
        return Ok(fail(
            "unsupported_response_type",
            "Only response_type=code is supported",
        ));
    }

    let prompts: Vec<String> = get("prompt")
        .unwrap_or_default()
        .split_whitespace()
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .collect();
    let has_prompt = |name: &str| prompts.iter().any(|prompt| prompt == name);
    if has_prompt("none") && prompts.len() > 1 {
        return Ok(fail(
            "invalid_request",
            "prompt=none cannot be combined with other prompt values",
        ));
    }
    let max_age = match get("max_age").filter(|value| !value.is_empty()) {
        Some(raw) => match raw.parse::<i64>() {
            Ok(value) if value >= 0 => Some(value),
            _ => {
                return Ok(fail(
                    "invalid_request",
                    "max_age must be a non-negative integer",
                ))
            }
        },
        None => None,
    };

    let scopes = parse_scopes(&get("scope").unwrap_or_else(|| "openid".into()));
    if let Err(error) = assert_scopes_allowed(&app_row, &scopes) {
        return Ok(fail("invalid_scope", &error.description));
    }

    let code_challenge = get("code_challenge").filter(|s| !s.is_empty());
    let code_challenge_method = get("code_challenge_method").filter(|s| !s.is_empty());
    if let Err(error) = crate::services::oidc::tokens::validate_pkce(
        &app_row,
        code_challenge.as_deref(),
        code_challenge_method.as_deref(),
    ) {
        return Ok(fail(&error.error, &error.description));
    }

    let login_hint = get("login_hint");

    let reauthenticate = has_prompt("login") || has_prompt("select_account");
    if caller
        .as_ref()
        .and_then(|caller| caller.user_id.as_deref())
        .is_none()
        || reauthenticate
    {
        if has_prompt("none") {
            return Ok(fail("login_required", "The user is not signed in"));
        }
        return Ok(crate::web::redirect(&sign_in_target(
            &state,
            &headers,
            &uri,
            login_hint.as_deref(),
            has_prompt("select_account"),
            reauthenticate,
        )));
    }
    let Some(caller) = caller else {
        return Ok(fail("login_required", "The user is not signed in"));
    };
    let user_id = caller.user_id.clone().unwrap_or_default();
    let session_id = caller.session_id.clone();

    // A hint that names a different account means the current session is not
    // the one the client wants.
    if let Some(hint) = login_hint.as_deref().filter(|value| !value.is_empty()) {
        if let Some(hinted) = hinted_user.as_ref() {
            if hinted.id != user_id {
                if has_prompt("none") {
                    return Ok(fail(
                        "login_required",
                        "The requested account is not signed in",
                    ));
                }
                return Ok(crate::web::redirect(&sign_in_target(
                    &state,
                    &headers,
                    &uri,
                    Some(hint),
                    has_prompt("select_account"),
                    true,
                )));
            }
        }
    }

    if let Some(max_age) = max_age {
        let auth_time = session_auth_time(&state, session_id.as_deref().unwrap_or("")).await?;
        let now = orbitid_core::http::now() / 1000;
        if max_age == 0 || auth_time.is_none_or(|auth_time| now - auth_time > max_age) {
            if has_prompt("none") {
                return Ok(fail(
                    "login_required",
                    "The user must sign in again (max_age)",
                ));
            }
            return Ok(crate::web::redirect(&sign_in_target(
                &state,
                &headers,
                &uri,
                login_hint.as_deref(),
                has_prompt("select_account"),
                true,
            )));
        }
    }

    // Organization-owned applications: only members of the owning organization
    // and users an operator granted access may continue. The client already
    // proved it is registered (client_id + redirect_uri), so `access_denied` to
    // its redirect URI reveals nothing new. The token endpoint re-checks under
    // locks; this is the early refusal.
    if !orbitid_identity::app_access::user_may_use_application(
        &state.pool,
        &app_row.id,
        app_row.organization_id.as_deref(),
        &user_id,
    )
    .await?
    {
        return Ok(fail(
            "access_denied",
            "The user is not allowed to use this application",
        ));
    }

    // Stored consent alone does not authorize a new offline grant (Core §11).
    // Only explicitly trusted apps with offline_access on their allowlist
    // have an operator-approved exception. prompt=consent always wins.
    let offline = scopes.iter().any(|s| s == "offline_access");
    let needs_consent = has_prompt("consent")
        || (app_row.consent_screen_enabled
            && (offline || !has_consent(&state, &app_row.id, &user_id, &scopes).await?));
    if needs_consent && has_prompt("none") {
        return Ok(fail(
            "consent_required",
            "The user has not consented to this request",
        ));
    }
    if needs_consent {
        return Ok(crate::web::redirect(&consent_url(
            &state,
            &app_row.name,
            &app_row.client_id,
            &scopes.join(" "),
            &current_url(&state, &headers, &uri),
        )));
    }

    let code = issue_authorization_code(
        &state,
        crate::services::oidc::tokens::IssueCodeInput {
            application: &app_row,
            user_id: &user_id,
            scopes: &scopes,
            redirect_uri: &redirect_uri,
            code_challenge: code_challenge.as_deref(),
            code_challenge_method: code_challenge_method.as_deref(),
            nonce: get("nonce").as_deref(),
            session_id: session_id.as_deref(),
        },
    )
    .await?;
    Ok(authorize_response(
        &redirect_uri,
        &[
            ("code", Some(&code)),
            ("state", state_param.as_deref()),
            ("iss", Some(&issuer)),
        ],
        response_mode,
    ))
}

fn error_body(error: &crate::services::oidc::shared::OAuthError) -> serde_json::Value {
    json!({ "error": error.error, "error_description": error.description })
}
