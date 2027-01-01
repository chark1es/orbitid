//! Public organization invitation-acceptance link
//! (`modules/org-client/public.ts`). Logo files are served by `crate::images`.

use axum::extract::State;
use axum::http::Uri;
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use orbitid_core::crypto::sha256;
use orbitid_core::error::{error_codes, OrbitError, Result};
use orbitid_core::http::now;
use orbitid_core::models::OrganizationInvitationRow;
use orbitid_core::state::AppState;
use orbitid_identity::org_domains::user_verified_emails;
use orbitid_identity::org_shared::{
    application_page, invitation_form_url, invitation_url_for_base,
};
use orbitid_identity::orgs::accept_invitation;
use orbitid_identity::users::find_email;

use crate::util::validate_redirect_url;

use super::{optional_caller, query_map};

fn redirect(target: &str) -> Result<Response> {
    let location = HeaderValue::from_str(target).map_err(|_| {
        OrbitError::unprocessable(
            error_codes::FORM_PARAM_FORMAT_INVALID,
            "redirect_url is not a valid URL",
        )
    })?;
    Ok((StatusCode::FOUND, [(header::LOCATION, location)]).into_response())
}

/// Added to the link a sign-in returns to, see [`signed_out_target`].
const SIGNED_IN: &str = "signed_in";

/// Where a signed-out invitee continues: to create the account the invitation is
/// for, or to sign in to it when it exists. Creating it joins the organization
/// once the address is verified. Signing in comes back to this link, which then
/// accepts. That return trip is marked, so a browser that keeps the session from
/// this server (blocked third-party cookies) is sent on instead of in circles.
async fn signed_out_target(
    state: &AppState,
    home: &str,
    invitation: &OrganizationInvitationRow,
    ticket: &str,
    requested: Option<&str>,
    has_override: bool,
) -> Result<String> {
    // The same rule as sign-up, which refuses an address somebody already has: an
    // unverified one counts too when sign-up would not verify it.
    let verifies = state
        .settings
        .get()
        .attributes
        .email_address
        .verify_at_sign_up;
    let has_account = find_email(state, &invitation.email)
        .await?
        .is_some_and(|row| row.verified || (!verifies && row.user_id.is_some()));
    let page = if has_account { "sign-in" } else { "sign-up" };
    let url = application_page(home, page, state.base_url())?;
    // The form follows a URL on its own origin, and this link. Another origin is
    // reached through the link, which checked it against the allowed ones.
    let leaves_home = requested
        .and_then(|requested| url::Url::parse(requested).ok())
        .is_some_and(|requested| requested.origin() != url.origin());
    let signup = (!has_account).then_some((ticket, invitation.email.as_str()));
    if !has_account && !leaves_home {
        let form = invitation_form_url(url.clone(), signup, requested);
        // A long stored destination may fit on its own but exceed the callback limit once encoded.
        if requested.is_none() || has_override || form.len() <= 2048 {
            return Ok(form);
        }
    }
    // Accept reloads the stored destination. Only a query override needs to travel with the ticket.
    // The instance-hosted form uses the canonical SDK and only resumes its own Accept URL.
    let base = if url::Url::parse(state.base_url()).is_ok_and(|base| base.origin() == url.origin())
    {
        state.base_url()
    } else {
        state.public_auth_base_url()
    };
    let mut link = format!("{}&{SIGNED_IN}=1", invitation_url_for_base(base, ticket));
    if let Some(requested) = requested.filter(|_| has_override) {
        link.push_str("&redirect_url=");
        link.extend(url::form_urlencoded::byte_serialize(requested.as_bytes()));
    }
    Ok(invitation_form_url(url, signup, Some(&link)))
}

pub async fn accept_invitation_link(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: Uri,
) -> Result<Response> {
    let query = query_map(&uri);
    let Some(ticket) = query.get("ticket").cloned() else {
        return Err(
            OrbitError::bad_request(error_codes::FORM_PARAM_MISSING, "ticket is missing")
                .with_meta(serde_json::json!({ "param_name": "ticket" })),
        );
    };
    let invitation = sqlx::query_as::<_, OrganizationInvitationRow>(
        "SELECT * FROM organization_invitations WHERE token_hash = $1",
    )
    .bind(sha256(&ticket))
    .fetch_optional(&state.pool)
    .await?;
    let Some(invitation) = invitation else {
        return Err(OrbitError::unprocessable(
            error_codes::TICKET_INVALID,
            "Organization invitation ticket is invalid",
        ));
    };
    if invitation.status == "revoked" {
        return Err(OrbitError::unprocessable(
            error_codes::TICKET_INVALID,
            "Organization invitation has been revoked",
        ));
    }
    let mut signed_out = false;
    if invitation.status == "pending" {
        if invitation.expires_at.map(|at| at <= now()).unwrap_or(false) {
            return Err(OrbitError::unprocessable(
                error_codes::TICKET_EXPIRED,
                "Organization invitation has expired",
            ));
        }
        if let Some(caller) = optional_caller(&state, &uri, &headers).await? {
            if user_verified_emails(&state, &caller.user_id)
                .await?
                .contains(&invitation.email.to_lowercase())
            {
                accept_invitation(&state, &invitation, &caller.user_id).await?;
            }
        } else {
            signed_out = !query.contains_key(SIGNED_IN);
        }
    }
    let override_url = query
        .get("redirect_url")
        .map(String::as_str)
        .filter(|value| !value.is_empty());
    let requested = validate_redirect_url(
        &state,
        override_url.or(invitation.redirect_url.as_deref()),
        "redirect_url",
    )?;
    let settings = state.settings.get();
    let home = if settings.application.home_url.is_empty() {
        state.env.base_url.clone()
    } else {
        settings.application.home_url.clone()
    };
    if signed_out {
        let target = signed_out_target(
            &state,
            &home,
            &invitation,
            &ticket,
            requested.as_deref(),
            override_url.is_some(),
        )
        .await?;
        return redirect(&target);
    }
    redirect(&requested.unwrap_or(home))
}
