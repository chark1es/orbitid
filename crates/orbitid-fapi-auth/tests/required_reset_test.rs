//! `users.password_reset_required`: an operator-set password must be replaced
//! before any sign-in creates a session.

mod common;

use axum::http::StatusCode;
use common::{harness, seed_user, Harness};
use orbitid_core::crypto::encrypt;
use orbitid_core::testing::TestClient;
use orbitid_credentials::mfa::totp_code_at;
use orbitid_fapi_auth::external::{handle_external_identity, ExternalIdentityFlow};
use orbitid_identity::external_identity::ExternalProfile;
use orbitid_platform::mail::{latest_code_for, EmailTemplate};
use serde_json::{json, Value};

const EMAIL: &str = "manual@example.com";
const TEMPORARY: &str = "Temp0rary-pass!";
const CHOSEN: &str = "Ch0sen-by-user!";
const TOTP_SECRET: &str = "JBSWY3DPEHPK3PXP";

async fn seed_flagged(h: &Harness) -> String {
    let user = seed_user(h, EMAIL, TEMPORARY).await;
    sqlx::query("UPDATE users SET password_reset_required = true WHERE id = $1")
        .bind(user.id())
        .execute(&h.state().pool)
        .await
        .unwrap();
    user.id().to_string()
}

async fn post(client: &TestClient, path: &str, body: Value) -> (StatusCode, Value) {
    let response = client.post(path, Some(body), &[]).await;
    (response.status, response.value())
}

async fn sign_in(client: &TestClient, password: &str) -> (StatusCode, Value) {
    post(
        client,
        "/v1/client/sign_ins",
        json!({ "identifier": EMAIL, "password": password }),
    )
    .await
}

/// Runs one step of the sign-in in `value` and returns the answer.
async fn step(
    client: &TestClient,
    value: &Value,
    action: &str,
    body: Value,
) -> (StatusCode, Value) {
    let id = value["response"]["id"].as_str().expect("sign-in id");
    post(client, &format!("/v1/client/sign_ins/{id}/{action}"), body).await
}

fn assert_held(status: StatusCode, value: &Value) {
    assert_eq!(status, StatusCode::OK, "{value}");
    assert_eq!(value["response"]["status"], "needs_new_password", "{value}");
    assert!(value["response"]["created_session_id"].is_null());
    assert_eq!(value["client"]["sessions"], json!([]), "{value}");
}

fn assert_complete(status: StatusCode, value: &Value) {
    assert_eq!(status, StatusCode::OK, "{value}");
    assert_eq!(value["response"]["status"], "complete", "{value}");
    assert!(value["response"]["created_session_id"].is_string());
}

async fn still_required(h: &Harness) -> bool {
    sqlx::query_scalar(
        "SELECT password_reset_required FROM users WHERE id = \
         (SELECT user_id FROM email_addresses WHERE email = $1)",
    )
    .bind(EMAIL)
    .fetch_one(&h.state().pool)
    .await
    .unwrap()
}

async fn count(h: &Harness, sql: &str) -> i64 {
    sqlx::query_scalar(sql)
        .fetch_one(&h.state().pool)
        .await
        .unwrap()
}

#[tokio::test]
async fn a_temporary_password_is_replaced_before_a_session_exists() {
    let h = harness().await;
    seed_flagged(&h).await;

    let (status, held) = sign_in(&h.client, TEMPORARY).await;
    assert_held(status, &held);
    assert_eq!(count(&h, "SELECT count(*) FROM sessions").await, 0);

    let (status, same) = step(
        &h.client,
        &held,
        "reset_password",
        json!({ "password": TEMPORARY }),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(same["errors"][0]["code"], "form_password_unchanged");
    let (status, _) = step(
        &h.client,
        &held,
        "reset_password",
        json!({ "password": "short" }),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(still_required(&h).await);

    let (status, done) = step(
        &h.client,
        &held,
        "reset_password",
        json!({ "password": CHOSEN }),
    )
    .await;
    assert_complete(status, &done);
    assert!(!still_required(&h).await);
    assert_eq!(
        count(
            &h,
            "SELECT count(*) FROM webhook_events WHERE type = 'user.updated' \
             AND payload::text LIKE '%\"password_reset_required\": false%'"
        )
        .await,
        1
    );

    // The answered attempt is spent, and only the chosen password works now.
    let (status, _) = step(
        &h.client,
        &held,
        "reset_password",
        json!({ "password": "An0ther-pass!" }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let browser = h.other_browser();
    let (status, _) = sign_in(&browser, TEMPORARY).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let (status, again) = sign_in(&browser, CHOSEN).await;
    assert_complete(status, &again);
}

#[tokio::test]
async fn an_email_code_does_not_get_around_it() {
    let h = harness().await;
    seed_flagged(&h).await;
    let (_, created) = post(
        &h.client,
        "/v1/client/sign_ins",
        json!({ "identifier": EMAIL }),
    )
    .await;
    // Holding a sign-in is not enough: a factor has to be verified first.
    let (status, _) = step(
        &h.client,
        &created,
        "reset_password",
        json!({ "password": CHOSEN }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    step(
        &h.client,
        &created,
        "prepare_first_factor",
        json!({ "strategy": "email_code" }),
    )
    .await;
    let code = latest_code_for(&h.app.app_state(), EMAIL, None).expect("code");
    let (status, held) = step(
        &h.client,
        &created,
        "attempt_first_factor",
        json!({ "strategy": "email_code", "code": code }),
    )
    .await;
    assert_held(status, &held);
    let (status, done) = step(
        &h.client,
        &held,
        "reset_password",
        json!({ "password": CHOSEN }),
    )
    .await;
    assert_complete(status, &done);
}

#[tokio::test]
async fn the_second_factor_comes_before_the_new_password() {
    let h = harness().await;
    let user_id = seed_flagged(&h).await;
    let secret = encrypt(&h.state().env.encryption_key, TOTP_SECRET).unwrap();
    sqlx::query("UPDATE users SET totp_secret_enc = $1, totp_verified = true WHERE id = $2")
        .bind(secret)
        .bind(&user_id)
        .execute(&h.state().pool)
        .await
        .unwrap();

    let (_, pending) = sign_in(&h.client, TEMPORARY).await;
    assert_eq!(pending["response"]["status"], "needs_second_factor");
    let (status, _) = step(
        &h.client,
        &pending,
        "reset_password",
        json!({ "password": CHOSEN }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    let code = totp_code_at(TOTP_SECRET, orbitid_core::http::now() / 1000).unwrap();
    let (status, held) = step(
        &h.client,
        &pending,
        "attempt_second_factor",
        json!({ "strategy": "totp", "code": code, "trust_device": true }),
    )
    .await;
    assert_held(status, &held);
    assert_eq!(count(&h, "SELECT count(*) FROM trusted_devices").await, 0);

    // The session records the second factor, and it is not asked for twice.
    let (status, done) = step(
        &h.client,
        &held,
        "reset_password",
        json!({ "password": CHOSEN }),
    )
    .await;
    assert_complete(status, &done);
    let age = &done["client"]["sessions"][0]["factor_verification_age"];
    assert_ne!(age[1], json!(-1), "{age}");
}

#[tokio::test]
async fn a_newer_password_is_not_overwritten_by_a_waiting_sign_in() {
    let h = harness().await;
    seed_flagged(&h).await;
    let (_, waiting) = sign_in(&h.client, TEMPORARY).await;

    // The owner recovers the account elsewhere, which meets the requirement.
    let owner = h.other_browser();
    let (_, recovery) = post(
        &owner,
        "/v1/client/sign_ins",
        json!({ "identifier": EMAIL, "strategy": "reset_password_email_code" }),
    )
    .await;
    step(&owner, &recovery, "prepare_first_factor", json!({})).await;
    let code = latest_code_for(
        &h.app.app_state(),
        EMAIL,
        Some(EmailTemplate::ResetPasswordCode),
    )
    .expect("reset code");
    step(
        &owner,
        &recovery,
        "attempt_first_factor",
        json!({ "strategy": "reset_password_email_code", "code": code }),
    )
    .await;
    let (status, recovered) = step(
        &owner,
        &recovery,
        "reset_password",
        json!({ "password": CHOSEN }),
    )
    .await;
    assert_complete(status, &recovered);
    assert!(!still_required(&h).await);

    let (status, refused) = step(
        &h.client,
        &waiting,
        "reset_password",
        json!({ "password": "Attack3r-pass!" }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(refused["errors"][0]["code"], "client_state_invalid");
    let (status, value) = sign_in(&h.other_browser(), CHOSEN).await;
    assert_complete(status, &value);
}

#[tokio::test]
async fn an_instance_without_passwords_does_not_ask() {
    let h = harness().await;
    seed_flagged(&h).await;
    h.state()
        .settings
        .update(json!({ "attributes": { "password": { "enabled": false, "required": false } } }))
        .await
        .unwrap();
    let (_, created) = post(
        &h.client,
        "/v1/client/sign_ins",
        json!({ "identifier": EMAIL }),
    )
    .await;
    step(
        &h.client,
        &created,
        "prepare_first_factor",
        json!({ "strategy": "email_code" }),
    )
    .await;
    let code = latest_code_for(&h.app.app_state(), EMAIL, None).expect("code");
    let (status, done) = step(
        &h.client,
        &created,
        "attempt_first_factor",
        json!({ "strategy": "email_code", "code": code }),
    )
    .await;
    assert_complete(status, &done);
}

async fn external_sign_in(h: &Harness, provider: &str) -> String {
    let client = h.client.get("/v1/client", &[]).await.value();
    let flow = ExternalIdentityFlow {
        client_id: client["response"]["id"].as_str().unwrap().to_string(),
        kind: "sign_in".into(),
        owner_id: None,
        user_id: None,
        redirect_url: "http://localhost:3000/done".into(),
        action_complete_redirect_url: None,
        trusted_device_token: None,
    };
    let profile = ExternalProfile {
        provider: provider.into(),
        provider_user_id: "subject-1".into(),
        email: Some(EMAIL.into()),
        email_verified: Some(true),
        ..Default::default()
    };
    handle_external_identity(h.state(), &flow, &profile)
        .await
        .unwrap()
        .redirect_to
}

#[tokio::test]
async fn a_social_sign_in_is_sent_back_to_choose_a_password() {
    let h = harness().await;
    seed_flagged(&h).await;
    let redirect = external_sign_in(&h, "google").await;
    assert!(
        redirect.contains("__orbit_status=needs_new_password"),
        "{redirect}"
    );
    let client = h.client.get("/v1/client", &[]).await.value();
    assert_eq!(
        client["response"]["sign_in"]["status"],
        "needs_new_password"
    );
    assert_eq!(client["response"]["sessions"], json!([]));
    // A provider key shaped like a connection, with no such connection.
    let redirect = external_sign_in(&h, "oidc_lookalike").await;
    assert!(
        redirect.contains("__orbit_status=needs_new_password"),
        "{redirect}"
    );
}

#[tokio::test]
async fn enterprise_sso_is_exempt_and_leaves_the_requirement_in_place() {
    let h = harness().await;
    let user_id = seed_flagged(&h).await;
    let now = orbitid_core::http::now();
    sqlx::query(
        "INSERT INTO enterprise_connections (id, name, protocol, provider, domains, active, \
         allow_subdomains, allow_idp_initiated, sync_user_attributes, \
         disable_additional_identifications, config, created_at, updated_at) \
         VALUES ('ent_1', 'ent_1', 'oidc', 'custom', '[]'::jsonb, true, false, false, true, \
         false, '{}'::jsonb, $1, $1)",
    )
    .bind(now)
    .execute(&h.state().pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO external_accounts (id, user_id, provider, provider_user_id, email_address, \
         first_name, last_name, approved_scopes, public_metadata, created_at, updated_at) \
         VALUES ('eac_1', $1, 'oidc_ent_1', 'subject-1', $2, '', '', '', '{}'::jsonb, $3, $3)",
    )
    .bind(&user_id)
    .bind(EMAIL)
    .bind(now)
    .execute(&h.state().pool)
    .await
    .unwrap();

    let redirect = external_sign_in(&h, "oidc_ent_1").await;
    assert!(redirect.contains("__orbit_status=complete"), "{redirect}");
    assert!(still_required(&h).await);
}
