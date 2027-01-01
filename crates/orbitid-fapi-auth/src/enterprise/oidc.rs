use axum::extract::{Path, RawQuery, State};
use axum::http::HeaderMap;
use orbitid_core::error::{error_codes, OrbitError, Result};
use orbitid_core::state::AppState;
use orbitid_federation::adapters::pkce_challenge;
use orbitid_federation::saml::SamlCache;
use orbitid_federation::saml::{
    enterprise_oidc_authorize_url, enterprise_oidc_profile, exchange_enterprise_oidc_code,
    fetch_enterprise_user_info, get_oidc_discovery, saml_authorize_url, verify_enterprise_id_token,
    EnterpriseAuthorizeParams,
};
use orbitid_identity::client_auth::regenerate_client_token;

use crate::external::handle_external_identity;
use crate::util::{clear_oauth_browser_cookie, oauth_browser_cookie, query_map, Reply};

use super::common::*;
use super::flow::*;
use super::saml::to_identity_profile;

fn callback_url(base: &str, id: &str) -> String {
    format!("{base}/v1/client/enterprise/oidc_callback/{id}")
}

/// `GET /v1/client/enterprise/start`.
pub async fn start(
    State(state): State<AppState>,
    headers: HeaderMap,
    RawQuery(raw_query): RawQuery,
) -> Result<Reply> {
    let query = query_map(raw_query.as_deref());
    let connection = match query.get("connection_id") {
        Some(id) => match find_active_connection(&state, id).await? {
            Some(connection) => connection,
            None => {
                return Err(OrbitError::not_found(
                    error_codes::RESOURCE_NOT_FOUND,
                    "Enterprise connection not found",
                ))
            }
        },
        None => {
            let identifier = query
                .get("identifier")
                .or_else(|| query.get("domain"))
                .or_else(|| query.get("email_address"))
                .map(String::as_str)
                .unwrap_or("");
            match find_connection_for_identifier(&state, identifier).await? {
                Some(connection) => connection,
                None => {
                    return Err(OrbitError::not_found(
                        error_codes::RESOURCE_NOT_FOUND,
                        "No enterprise connection matches this identifier",
                    ))
                }
            }
        }
    };
    let (mut flow, nonce) = flow_from_query(&state, &headers, &query, &connection).await?;
    let base = flow.auth_base.url(&state);
    let cookie = oauth_browser_cookie(&state, &headers, &nonce, flow.auth_base);
    let provider = provider_for(&connection.protocol, &connection.id);
    if connection.protocol == "saml" {
        let value = create_enterprise_state(&state, &provider, &flow, None, None).await?;
        let cache = SamlCache::new(state.pool.clone());
        let request = saml_authorize_url(&cache, base, &connection, &value).await?;
        return Ok(Reply::redirect(request.url).cookie(Some(cookie)));
    }
    let discovery = get_oidc_discovery(&state, &connection).await?;
    flow.issuer = Some(discovery.issuer.clone());
    flow.require_iss = discovery.authorization_response_iss_parameter_supported;
    let nonce = orbitid_core::crypto::random_token(16);
    let code_verifier = orbitid_core::crypto::random_token(32);
    let value =
        create_enterprise_state(&state, &provider, &flow, Some(&code_verifier), Some(&nonce))
            .await?;
    let url = enterprise_oidc_authorize_url(
        &connection,
        &discovery,
        &EnterpriseAuthorizeParams {
            redirect_uri: callback_url(base, &connection.id),
            state: value,
            nonce,
            code_challenge: pkce_challenge(&code_verifier),
            scope: None,
        },
    )?;
    Ok(Reply::redirect(url).cookie(Some(cookie)))
}

/// `GET /v1/client/enterprise/oidc_callback/:id`.
pub async fn oidc_callback(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    RawQuery(raw_query): RawQuery,
) -> Result<Reply> {
    let connection = require_connection(&state, &id).await?;
    if connection.protocol != "oidc" {
        return Err(OrbitError::not_found(
            error_codes::RESOURCE_NOT_FOUND,
            "Enterprise OIDC connection not found",
        ));
    }
    if !connection.active {
        return Err(OrbitError::forbidden(
            error_codes::NOT_ALLOWED_ACCESS,
            "Enterprise connection is inactive",
        ));
    }
    let params = crate::oauth::CallbackParams::parse(
        raw_query.as_deref().unwrap_or_default().as_bytes(),
        false,
    )
    .ok_or_else(|| {
        enterprise_error(
            error_codes::OAUTH_CALLBACK_ERROR,
            "Invalid authorization response",
        )
    })?;
    let value = Some(&params.state)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| enterprise_error(error_codes::OAUTH_CALLBACK_ERROR, "Missing OIDC state"))?;
    let provider = provider_for("oidc", &connection.id);
    let Some(taken) = take_enterprise_state(&state, value, &provider).await? else {
        return Err(OrbitError::bad_request(
            error_codes::VERIFICATION_FAILED,
            "Enterprise SSO state is invalid or expired",
        ));
    };
    let base = taken.flow.auth_base.url(&state);
    let presented =
        orbitid_core::http::cookies::get_cookie(&headers, orbitid_federation::BROWSER_COOKIE);
    if !orbitid_federation::browser_matches(
        presented,
        taken.flow.browser_hash.as_deref().unwrap_or_default(),
    ) {
        return Err(OrbitError::bad_request(
            error_codes::VERIFICATION_FAILED,
            orbitid_federation::browser_mismatch_message(base, "GET"),
        ));
    }
    if !orbitid_federation::oidc::valid_response_issuer(
        taken.flow.issuer.as_deref(),
        taken.flow.require_iss,
        params.issuer.as_deref(),
    ) {
        return Err(enterprise_error(
            error_codes::OAUTH_CALLBACK_ERROR,
            "Invalid authorization issuer",
        ));
    }
    if params.error.is_some() {
        return Err(enterprise_error(
            error_codes::OAUTH_CALLBACK_ERROR,
            "Enterprise authorization failed",
        ));
    }
    let code = params.code.as_ref().ok_or_else(|| {
        enterprise_error(
            error_codes::OAUTH_CALLBACK_ERROR,
            "Missing authorization code",
        )
    })?;
    let discovery = get_oidc_discovery(&state, &connection).await?;
    if taken
        .flow
        .issuer
        .as_ref()
        .is_some_and(|i| i != &discovery.issuer)
        || taken.nonce.is_none()
        || taken.code_verifier.is_none()
    {
        return Err(enterprise_error(
            error_codes::OAUTH_CALLBACK_ERROR,
            "Invalid OIDC transaction",
        ));
    }
    let redirect_uri = callback_url(base, &connection.id);
    let tokens = exchange_enterprise_oidc_code(
        &state,
        &connection,
        &discovery,
        code,
        &redirect_uri,
        taken.code_verifier.as_deref(),
    )
    .await?;
    let id_token = tokens.id_token.as_deref().ok_or_else(|| {
        enterprise_error(error_codes::OAUTH_CALLBACK_ERROR, "Missing OIDC ID token")
    })?;
    let mut claims = verify_enterprise_id_token(
        &state,
        &connection,
        &discovery,
        id_token,
        taken.nonce.as_deref(),
    )
    .await?;
    if discovery.userinfo_endpoint.is_some() {
        if let Ok(info) = fetch_enterprise_user_info(&state, &discovery, &tokens.access_token).await
        {
            claims = orbitid_federation::oidc::merge_userinfo(claims, info)?;
        }
    }
    let mut profile = to_identity_profile(&enterprise_oidc_profile(&connection, &claims, &tokens)?);
    if let Some(email) = &profile.email {
        if !email
            .rsplit_once('@')
            .is_some_and(|(_, domain)| domain_matches(&connection, domain))
        {
            profile.email_verified = Some(false);
        }
    }
    let base = taken.flow.auth_base;
    let (_, cookie) =
        regenerate_client_token(&state, &headers, &taken.flow.client_id, base).await?;
    // The binding cookie is single-use.
    let mut cookies = vec![cookie, clear_oauth_browser_cookie(&state, &headers, base)];
    let flow = identity_flow(&taken.flow, &headers);
    let result = handle_external_identity(&state, &flow, &profile).await?;
    cookies.extend(result.trusted_cookie(base.is_secure(&state, &headers)));
    Ok(Reply::redirect(result.redirect_to).cookies(cookies))
}
