//! The new password an operator asked for (`users.password_reset_required`).
//!
//! Unlike recovery there is no emailed code to consume: the sign-in reached
//! `needs_new_password` by verifying every factor the account needs, so setting
//! the password also completes it.

use axum::http::HeaderMap;
use orbitid_core::error::{error_codes, OrbitError, Result};
use orbitid_core::models::{SignInRow, UserRow};
use orbitid_core::state::AppState;

use crate::signin::complete::CompleteOptions;
use crate::signin::core::{
    as_sign_in_state, complete_sign_in_on, save_sign_in_state_on, transition_sign_in_on,
    SignInTransition,
};
use crate::signin::helpers::{apply_client_token, completion_options, notify_session};
use crate::signin::reset::{send_password_changed_email, store_new_password_on};

/// Replaces the password and creates the session in one transaction.
pub(super) async fn finish(
    state: &AppState,
    headers: &HeaderMap,
    row: &SignInRow,
    user: &UserRow,
    password: &str,
    sign_out: bool,
    cookies: &mut Vec<String>,
) -> Result<()> {
    // Once the requirement is met elsewhere, this attempt is over whatever was
    // typed, which may well be the password chosen there.
    let replacement = if user.password_reset_required {
        orbitid_credentials::assert_password_valid(state, password).await?;
        orbitid_credentials::assert_not_current_password(user.password_hash.as_deref(), password)
            .await?;
        Some(orbitid_credentials::hash_password(password).await?)
    } else {
        None
    };
    let mut next = as_sign_in_state(row);
    next.required_reset = None;
    let options = CompleteOptions {
        second_factor: next
            .second
            .as_ref()
            .is_some_and(|second| second.status.as_deref() == Some("verified")),
        ..completion_options(headers, state)
    };

    let mut tx = state.pool.begin().await?;
    orbitid_identity::locks::lock_client_then_user_on(&mut tx, &row.client_id, &user.id).await?;
    // The password may have been replaced since this attempt proved the old one
    // (another browser, or a recovery). That newer password must win.
    let still_required: bool =
        sqlx::query_scalar("SELECT password_reset_required FROM users WHERE id = $1")
            .bind(&user.id)
            .fetch_optional(&mut *tx)
            .await?
            .unwrap_or(false);
    let Some(password_hash) = replacement.filter(|_| still_required) else {
        // This attempt can never finish, so the browser must not be offered it again.
        let abandoned = SignInTransition {
            status: Some("abandoned"),
            ..Default::default()
        };
        transition_sign_in_on(&mut tx, row, abandoned).await?;
        tx.commit().await?;
        return Err(OrbitError::bad_request(
            error_codes::CLIENT_STATE_INVALID,
            "This password was already changed. Sign in again with the new one.",
        ));
    };
    // The version check makes a concurrent duplicate fail here, before it writes.
    let saved = save_sign_in_state_on(&mut tx, row, &next).await?;
    store_new_password_on(&mut tx, state, user, &password_hash, sign_out).await?;
    let completed = complete_sign_in_on(&mut tx, state, &saved, &options).await?;
    tx.commit().await?;

    apply_client_token(headers, state, cookies, completed.client_token);
    send_password_changed_email(state, user).await;
    if let Some(session_id) = &completed.session_id {
        notify_session(state, user, session_id).await?;
    }
    Ok(())
}
