//! OAuth application management routes, ported from `modules/oidc/applications.ts`.
//!
//! The TypeScript router guards `/v1/oauth_applications` itself (the route is
//! not part of the `backend` group), so this router applies
//! `require_secret_key` internally and `orbitid-server` mounts it publicly.

use axum::extract::{FromRequestParts, State};
use axum::http::request::Parts;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::json;

use orbitid_core::error::{error_codes, OrbitError};
use orbitid_core::http::{OrbitJson, PaginationQuery};
use orbitid_core::state::AppState;

use orbitid_platform::audit::{audit, AuditInput};

use crate::services::oidc::applications::{
    count_applications_owned, create_application, delete_application, list_applications_owned,
    require_application, rotate_client_secret, serialize_application,
    update_application_with_effects, valid_groups_claim, CreateApplicationInput, OwnerFilter,
    UpdateApplicationInput,
};
use crate::services::oidc::shared::{
    LIFETIME_BOUNDS_ACCESS, LIFETIME_BOUNDS_ID, LIFETIME_BOUNDS_REFRESH,
};

/// Secret-key guard for `/v1/oauth_applications`.
///
/// The TypeScript router applies `requireSecretKey` itself. In axum a
/// `from_fn` middleware cannot read `AppState` before `.with_state` is called,
/// so this extractor calls the same core check the server's backend middleware
/// uses (query-string refusal, bearer key, operator-session cookie hook and the
/// distributed failure budget).
struct SecretKeyGuard;

impl FromRequestParts<AppState> for SecretKeyGuard {
    type Rejection = OrbitError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, OrbitError> {
        if orbitid_core::http::query_has_credential(parts.uri.query()) {
            return Err(OrbitError::unauthorized(
                error_codes::SECRET_KEY_INVALID,
                "Send the secret key in the Authorization header, never in the query string",
            ));
        }
        let peer = orbitid_core::http::peer_addr(&parts.extensions);
        orbitid_core::http::check_secret_key(state, &parts.headers, peer).await?;
        Ok(Self)
    }
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/v1/oauth_applications", get(list).post(create))
        .route(
            "/v1/oauth_applications/{id}",
            get(detail).patch(update).delete(remove),
        )
        .route(
            "/v1/oauth_applications/{id}/rotate_secret",
            post(rotate_secret),
        )
}

fn unprocessable(param: &str, message: &str) -> OrbitError {
    OrbitError::unprocessable(error_codes::FORM_PARAM_VALUE_INVALID, message)
        .with_meta(json!({ "param_name": param }))
}

fn check_name(name: &str) -> Result<(), OrbitError> {
    if name.is_empty() || name.chars().count() > 256 {
        return Err(unprocessable(
            "name",
            "name must be between 1 and 256 characters",
        ));
    }
    Ok(())
}

fn check_urls(values: Option<&Vec<String>>, param: &str) -> Result<(), OrbitError> {
    let Some(values) = values else { return Ok(()) };
    if values.len() > 50 {
        return Err(unprocessable(param, "at most 50 entries are allowed"));
    }
    for value in values {
        if let Some(message) = redirect_uri_problem(value) {
            return Err(unprocessable(param, message));
        }
    }
    Ok(())
}

/// Schemes that run or read content in the browser instead of reaching an app.
const UNSAFE_REDIRECT_SCHEMES: [&str; 6] =
    ["javascript", "data", "vbscript", "file", "blob", "about"];

/// Why `value` cannot be a redirect URI, if it cannot. Any absolute URL is
/// allowed: http(s), or a custom scheme such as `myapp://callback` for native
/// apps (RFC 8252 §7.1). A fragment is refused (RFC 6749 §3.1.2).
fn redirect_uri_problem(value: &str) -> Option<&'static str> {
    let Ok(url) = url::Url::parse(value) else {
        return Some("must be a valid absolute URL");
    };
    if !url.username().is_empty() || url.password().is_some() {
        return Some("must not contain user credentials");
    }
    if url.scheme() == "http"
        && !matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))
    {
        return Some("must use HTTPS outside loopback");
    }
    if UNSAFE_REDIRECT_SCHEMES.contains(&url.scheme()) {
        return Some("must not use a javascript:, data:, vbscript:, file:, blob: or about: URL");
    }
    if value.contains('#') {
        return Some("must not contain a #fragment");
    }
    None
}

// RFC 8252 §7.1 private-use schemes are based on a reversed domain
// controlled by the app publisher. Ownership is checked at registration by the operator.
fn check_application_type(
    kind: &str,
    redirects: &[String],
    logout: &[String],
) -> Result<(), OrbitError> {
    if !matches!(kind, "native" | "web") {
        return Err(unprocessable("application_type", "Expected web or native"));
    }
    for (param, values) in [
        ("redirect_uris", redirects),
        ("post_logout_redirect_uris", logout),
    ] {
        for value in values {
            let Ok(url) = url::Url::parse(value) else {
                return Err(unprocessable(param, "Invalid redirect URI"));
            };
            let scheme = url.scheme();
            if matches!(scheme, "https" | "http") {
                continue;
            }
            if kind != "native"
                || !scheme.contains('.')
                || !scheme.split('.').all(|label| {
                    !label.is_empty()
                        && label.len() <= 63
                        && !label.starts_with('-')
                        && !label.ends_with('-')
                        && label
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
                })
                || url.has_authority()
                || !url.path().starts_with('/')
            {
                return Err(unprocessable(
                    param,
                    "Use a web URL or a native redirect such as com.example.app:/callback",
                ));
            }
        }
    }
    Ok(())
}

fn check_lifetime(value: Option<i64>, bounds: (i64, i64), param: &str) -> Result<(), OrbitError> {
    if let Some(value) = value {
        if value < bounds.0 || value > bounds.1 {
            return Err(unprocessable(
                param,
                &format!("must be between {} and {}", bounds.0, bounds.1),
            ));
        }
    }
    Ok(())
}

/// `organization_id` must be a non-empty id when present.
fn check_owner(value: Option<&str>) -> Result<(), OrbitError> {
    if value.is_some_and(|id| id.trim().is_empty()) {
        return Err(unprocessable(
            "organization_id",
            "organization_id must be an organization id or null",
        ));
    }
    Ok(())
}

/// `string | null | absent` for PATCH: absent is `None`, `null` is
/// `Some(None)` (make the application instance-wide).
fn nullable_string<'de, D>(deserializer: D) -> Result<Option<Option<String>>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    match serde_json::Value::deserialize(deserializer)? {
        serde_json::Value::Null => Ok(Some(None)),
        serde_json::Value::String(text) => Ok(Some(Some(text))),
        _ => Err(serde::de::Error::custom("expected a string or null")),
    }
}

fn check_groups_claim(value: Option<&String>) -> Result<(), OrbitError> {
    if let Some(value) = value {
        if !valid_groups_claim(value) {
            return Err(unprocessable(
                "groups_claim",
                "groups_claim must be one of none, organizations, roles, all",
            ));
        }
    }
    Ok(())
}

#[derive(Debug, Deserialize)]
struct CreateApplicationBody {
    name: String,
    #[serde(default)]
    redirect_uris: Option<Vec<String>>,
    #[serde(default)]
    post_logout_redirect_uris: Option<Vec<String>>,
    #[serde(default)]
    scopes: Option<String>,
    #[serde(default)]
    public: Option<bool>,
    #[serde(default)]
    consent_screen_enabled: Option<bool>,
    #[serde(default)]
    pkce_required: Option<bool>,
    application_type: Option<String>,
    #[serde(default)]
    access_token_lifetime_seconds: Option<i64>,
    #[serde(default)]
    refresh_token_lifetime_seconds: Option<i64>,
    #[serde(default)]
    id_token_lifetime_seconds: Option<i64>,
    #[serde(default)]
    groups_claim: Option<String>,
    #[serde(default)]
    organization_id: Option<String>,
    /// External billing portal (absolute https URL); `null` or omitted for none.
    #[serde(default, deserialize_with = "nullable_string")]
    billing_portal_url: Option<Option<String>>,
}

async fn create(
    State(state): State<AppState>,
    _guard: SecretKeyGuard,
    OrbitJson(body): OrbitJson<CreateApplicationBody>,
) -> Result<Response, OrbitError> {
    check_name(&body.name)?;
    check_application_type(
        body.application_type.as_deref().unwrap_or("web"),
        body.redirect_uris.as_deref().unwrap_or_default(),
        body.post_logout_redirect_uris
            .as_deref()
            .unwrap_or_default(),
    )?;
    check_urls(body.redirect_uris.as_ref(), "redirect_uris")?;
    check_urls(
        body.post_logout_redirect_uris.as_ref(),
        "post_logout_redirect_uris",
    )?;
    check_lifetime(
        body.access_token_lifetime_seconds,
        LIFETIME_BOUNDS_ACCESS,
        "access_token_lifetime_seconds",
    )?;
    check_lifetime(
        body.refresh_token_lifetime_seconds,
        LIFETIME_BOUNDS_REFRESH,
        "refresh_token_lifetime_seconds",
    )?;
    check_lifetime(
        body.id_token_lifetime_seconds,
        LIFETIME_BOUNDS_ID,
        "id_token_lifetime_seconds",
    )?;
    check_groups_claim(body.groups_claim.as_ref())?;
    check_owner(body.organization_id.as_deref())?;
    let billing_portal_url = orbitid_identity::billing::validate_billing_portal_url(
        &state,
        body.billing_portal_url
            .as_ref()
            .and_then(|url| url.as_deref()),
        "billing_portal_url",
    )
    .await?;
    let (row, client_secret) = create_application(
        &state,
        CreateApplicationInput {
            name: body.name,
            redirect_uris: body.redirect_uris,
            post_logout_redirect_uris: body.post_logout_redirect_uris,
            scopes: body.scopes,
            is_public: body.public,
            consent_screen_enabled: body.consent_screen_enabled,
            pkce_required: body.pkce_required,
            application_type: body.application_type,
            access_token_lifetime_seconds: body.access_token_lifetime_seconds,
            refresh_token_lifetime_seconds: body.refresh_token_lifetime_seconds,
            id_token_lifetime_seconds: body.id_token_lifetime_seconds,
            groups_claim: body.groups_claim,
            organization_id: body.organization_id,
            billing_portal_url,
        },
    )
    .await?;
    if let Some(organization_id) = row.organization_id.as_deref() {
        audit_owner_change(&state, &row.id, None, Some(organization_id), 0, 0).await;
    }
    Ok((
        StatusCode::CREATED,
        Json(serialize_application(&row, client_secret.as_deref())),
    )
        .into_response())
}

async fn list(
    State(state): State<AppState>,
    _guard: SecretKeyGuard,
    page: PaginationQuery,
    uri: axum::http::Uri,
) -> Result<Response, OrbitError> {
    // `organization_id=org_…` lists one organization's applications,
    // `organization_id=null` the instance-wide ones.
    let query = crate::web::query_map(uri.query());
    let owner = match query.get("organization_id").map(String::as_str) {
        None => OwnerFilter::Any,
        Some("null") => OwnerFilter::InstanceWide,
        Some("") => {
            return Err(unprocessable(
                "organization_id",
                "organization_id must not be empty",
            ))
        }
        Some(id) => OwnerFilter::Organization(id),
    };
    let rows = list_applications_owned(&state, owner, page.limit, page.offset).await?;
    let total = count_applications_owned(&state, owner).await?;
    Ok(Json(json!({
        "data": rows.iter().map(|row| serialize_application(row, None)).collect::<Vec<_>>(),
        "total_count": total,
    }))
    .into_response())
}

async fn detail(
    State(state): State<AppState>,
    _guard: SecretKeyGuard,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Result<Response, OrbitError> {
    let row = require_application(&state, &id).await?;
    Ok(Json(serialize_application(&row, None)).into_response())
}

#[derive(Debug, Default, Deserialize)]
struct UpdateApplicationBody {
    userinfo_requires_openid: Option<bool>,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    redirect_uris: Option<Vec<String>>,
    #[serde(default)]
    post_logout_redirect_uris: Option<Vec<String>>,
    #[serde(default)]
    scopes: Option<String>,
    #[serde(default)]
    consent_screen_enabled: Option<bool>,
    #[serde(default)]
    pkce_required: Option<bool>,
    application_type: Option<String>,
    #[serde(default)]
    access_token_lifetime_seconds: Option<i64>,
    #[serde(default)]
    refresh_token_lifetime_seconds: Option<i64>,
    #[serde(default)]
    id_token_lifetime_seconds: Option<i64>,
    #[serde(default)]
    groups_claim: Option<String>,
    #[serde(default, deserialize_with = "nullable_string")]
    organization_id: Option<Option<String>>,
    /// `null` or `""` clears the billing portal; omitted leaves it unchanged.
    #[serde(default, deserialize_with = "nullable_string")]
    billing_portal_url: Option<Option<String>>,
}

async fn update(
    State(state): State<AppState>,
    _guard: SecretKeyGuard,
    axum::extract::Path(id): axum::extract::Path<String>,
    OrbitJson(body): OrbitJson<UpdateApplicationBody>,
) -> Result<Response, OrbitError> {
    let row = require_application(&state, &id).await?;
    if body.userinfo_requires_openid == Some(false) && row.userinfo_requires_openid {
        return Err(unprocessable(
            "userinfo_requires_openid",
            "UserInfo scope enforcement cannot be disabled",
        ));
    }
    if body.application_type.is_some()
        || body.redirect_uris.is_some()
        || body.post_logout_redirect_uris.is_some()
    {
        if let Some(kind) = body
            .application_type
            .as_deref()
            .or(row.application_type.as_deref())
        {
            check_application_type(
                kind,
                body.redirect_uris
                    .as_deref()
                    .unwrap_or(&row.redirect_uris.0),
                body.post_logout_redirect_uris
                    .as_deref()
                    .unwrap_or(&row.post_logout_redirect_uris.0),
            )?;
        } else {
            // Edits to a grandfathered registration still validate newly added destinations.
            for (values, previous) in [
                (body.redirect_uris.as_ref(), &row.redirect_uris.0),
                (
                    body.post_logout_redirect_uris.as_ref(),
                    &row.post_logout_redirect_uris.0,
                ),
            ] {
                for uri in values
                    .into_iter()
                    .flatten()
                    .filter(|v| !previous.contains(v))
                {
                    check_application_type("web", std::slice::from_ref(uri), &[])?;
                }
            }
        }
    }
    let empty = body.name.is_none()
        && body.application_type.is_none()
        && body.userinfo_requires_openid.is_none()
        && body.redirect_uris.is_none()
        && body.post_logout_redirect_uris.is_none()
        && body.scopes.is_none()
        && body.consent_screen_enabled.is_none()
        && body.pkce_required.is_none()
        && body.access_token_lifetime_seconds.is_none()
        && body.refresh_token_lifetime_seconds.is_none()
        && body.id_token_lifetime_seconds.is_none()
        && body.groups_claim.is_none()
        && body.organization_id.is_none()
        && body.billing_portal_url.is_none();
    if empty {
        return Err(unprocessable("body", "at least one field is required"));
    }
    if let Some(name) = &body.name {
        check_name(name)?;
    }
    check_urls(body.redirect_uris.as_ref(), "redirect_uris")?;
    check_urls(
        body.post_logout_redirect_uris.as_ref(),
        "post_logout_redirect_uris",
    )?;
    check_lifetime(
        body.access_token_lifetime_seconds,
        LIFETIME_BOUNDS_ACCESS,
        "access_token_lifetime_seconds",
    )?;
    check_lifetime(
        body.refresh_token_lifetime_seconds,
        LIFETIME_BOUNDS_REFRESH,
        "refresh_token_lifetime_seconds",
    )?;
    check_lifetime(
        body.id_token_lifetime_seconds,
        LIFETIME_BOUNDS_ID,
        "id_token_lifetime_seconds",
    )?;
    check_groups_claim(body.groups_claim.as_ref())?;
    check_owner(
        body.organization_id
            .as_ref()
            .and_then(|owner| owner.as_deref()),
    )?;
    let billing_portal_url = match &body.billing_portal_url {
        Some(url) => Some(
            orbitid_identity::billing::validate_billing_portal_url(
                &state,
                url.as_deref(),
                "billing_portal_url",
            )
            .await?,
        ),
        None => None,
    };
    let (updated, effects) = update_application_with_effects(
        &state,
        &row,
        UpdateApplicationInput {
            userinfo_requires_openid: body.userinfo_requires_openid,
            name: body.name,
            redirect_uris: body.redirect_uris,
            post_logout_redirect_uris: body.post_logout_redirect_uris,
            scopes: body.scopes,
            consent_screen_enabled: body.consent_screen_enabled,
            pkce_required: body.pkce_required,
            application_type: body.application_type,
            access_token_lifetime_seconds: body.access_token_lifetime_seconds,
            refresh_token_lifetime_seconds: body.refresh_token_lifetime_seconds,
            id_token_lifetime_seconds: body.id_token_lifetime_seconds,
            groups_claim: body.groups_claim,
            organization_id: body.organization_id,
            billing_portal_url,
        },
    )
    .await?;
    if let Some((previous, owner)) = &effects.owner_change {
        audit_owner_change(
            &state,
            &updated.id,
            previous.as_deref(),
            owner.as_deref(),
            effects.revoked_grants,
            effects.deleted_access_grants,
        )
        .await;
    }
    Ok(Json(serialize_application(&updated, None)).into_response())
}

async fn remove(
    State(state): State<AppState>,
    _guard: SecretKeyGuard,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Result<Response, OrbitError> {
    let row = require_application(&state, &id).await?;
    delete_application(&state, &row).await?;
    Ok(Json(json!({
        "object": "oauth_application",
        "id": row.id,
        "deleted": true,
    }))
    .into_response())
}

async fn rotate_secret(
    State(state): State<AppState>,
    _guard: SecretKeyGuard,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Result<Response, OrbitError> {
    let row = require_application(&state, &id).await?;
    let (updated, client_secret) = rotate_client_secret(&state, &row).await?;
    Ok(Json(serialize_application(&updated, Some(&client_secret))).into_response())
}

/// Audit entry for an application's owning organization being set or changed.
async fn audit_owner_change(
    state: &AppState,
    application_id: &str,
    previous: Option<&str>,
    organization_id: Option<&str>,
    revoked_grants: u64,
    deleted_access_grants: u64,
) {
    audit(
        state,
        AuditInput::new("oauth_application.organization_changed")
            .actor(orbitid_identity::admin::AUDIT_ACTOR)
            .target_type("oauth_application")
            .target_id(application_id)
            .metadata(json!({
                "previous_organization_id": previous,
                "organization_id": organization_id,
                "revoked_grants": revoked_grants,
                "deleted_access_grants": deleted_access_grants,
            })),
    )
    .await;
}

#[cfg(test)]
mod tests {
    use super::redirect_uri_problem;

    #[test]
    fn redirect_uris_may_use_any_absolute_scheme() {
        for ok in [
            "https://app.example.com/callback",
            "http://127.0.0.1:47812/auth/callback",
            "myapp://callback",
            "com.example.app:/oauth2redirect",
        ] {
            assert_eq!(redirect_uri_problem(ok), None, "{ok}");
        }
    }

    #[test]
    fn redirect_uris_refuse_relative_unsafe_and_fragment_values() {
        for bad in [
            "/callback",
            "not a url",
            "javascript:alert(1)",
            "JavaScript:alert(1)",
            "data:text/html,hi",
            "file:///etc/passwd",
            "https://app.example.com/callback#done",
            "http://app.example.com/callback",
            "https://user@app.example.com/callback",
        ] {
            assert!(redirect_uri_problem(bad).is_some(), "{bad}");
        }
    }
}
