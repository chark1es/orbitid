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
use orbitid_platform::mail::{latest_code_for, latest_link_for, EmailTemplate};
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
async fn an_email_link_does_not_require_the_same_address_again_before_reset() {
    let h = harness().await;
    seed_flagged(&h).await;
    let (status, held) = sign_in_by_email_link(&h).await;
    assert_held(status, &held);
    let (status, done) = step(
        &h.client,
        &held,
        "reset_password",
        json!({ "password": CHOSEN }),
    )
    .await;
    assert_complete(status, &done);
    assert!(!still_required(&h).await);
}

#[tokio::test]
async fn an_email_link_still_requires_a_distinct_verified_address_before_reset() {
    let h = harness().await;
    let user_id = seed_flagged(&h).await;
    sqlx::query(
        "INSERT INTO email_addresses (id, user_id, email, verified, created_at, updated_at) \
         VALUES ('idn_other', $1, 'other@example.com', true, $2, $2)",
    )
    .bind(user_id)
    .bind(orbitid_core::http::now())
    .execute(&h.state().pool)
    .await
    .unwrap();
    let (status, pending) = sign_in_by_email_link(&h).await;
    assert_eq!(status, StatusCode::OK, "{pending}");
    assert_eq!(pending["response"]["status"], "needs_second_factor");
    let factors = pending["response"]["supported_second_factors"]
        .as_array()
        .unwrap();
    assert_eq!(factors.len(), 1);
    assert_eq!(factors[0]["email_address_id"], "idn_other");
    let (status, prepared) = step(
        &h.client,
        &pending,
        "prepare_second_factor",
        json!({ "strategy": "email_code" }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{prepared}");
    let code = latest_code_for(h.state(), "other@example.com", None).expect("second code");
    let (status, held) = step(
        &h.client,
        &prepared,
        "attempt_second_factor",
        json!({ "strategy": "email_code", "code": code }),
    )
    .await;
    assert_held(status, &held);
}

async fn sign_in_by_email_link(h: &Harness) -> (StatusCode, Value) {
    h.state()
        .settings
        .update(json!({ "attributes": { "emailAddress": { "usedForSecondFactor": true } } }))
        .await
        .unwrap();
    let (_, created) = post(
        &h.client,
        "/v1/client/sign_ins",
        json!({ "identifier": EMAIL }),
    )
    .await;
    let id = created["response"]["id"].as_str().unwrap();
    let (status, prepared) = step(
        &h.client,
        &created,
        "prepare_first_factor",
        json!({ "strategy": "email_link" }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{prepared}");
    let link = latest_link_for(h.state(), EMAIL).expect("magic link");
    let click = h.client.get(&link, &[]).await;
    assert!(click.headers["location"]
        .to_str()
        .unwrap()
        .contains("__orbit_status=verified"));
    let response = h
        .client
        .get(&format!("/v1/client/sign_ins/{id}"), &[])
        .await;
    (response.status, response.value())
}

async fn enable_totp(h: &Harness, user_id: &str) {
    let secret = encrypt(&h.state().env.encryption_key, TOTP_SECRET).unwrap();
    sqlx::query("UPDATE users SET totp_secret_enc = $1, totp_verified = true WHERE id = $2")
        .bind(secret)
        .bind(user_id)
        .execute(&h.state().pool)
        .await
        .unwrap();
}

async fn assert_switched_factor(h: &Harness, prepared: &str, strategy: &str, code: &str) {
    let (_, pending) = sign_in(&h.client, TEMPORARY).await;
    let (status, sent) = step(
        &h.client,
        &pending,
        "prepare_second_factor",
        json!({ "strategy": prepared }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{sent}");
    let verification = &sent["response"]["second_factor_verification"];
    assert_eq!(verification["strategy"], prepared);
    assert!(verification["expire_at"].is_number());

    let (status, held) = step(
        &h.client,
        &sent,
        "attempt_second_factor",
        json!({ "strategy": strategy, "code": code }),
    )
    .await;
    assert_held(status, &held);
    let verified = &held["response"]["second_factor_verification"];
    assert_eq!(verified["strategy"], strategy);
    assert_eq!(verified["status"], "verified", "{verified}");
    assert!(verified.get("email_address_id").is_none());
    assert!(verified.get("phone_number_id").is_none());
    assert!(verified["expire_at"].is_null());
}

#[tokio::test]
async fn switching_from_email_to_totp_before_reset_clears_the_prepared_code() {
    let h = harness().await;
    let user_id = seed_flagged(&h).await;
    enable_totp(&h, &user_id).await;
    h.state()
        .settings
        .update(json!({ "attributes": { "emailAddress": { "usedForSecondFactor": true } } }))
        .await
        .unwrap();
    let code = totp_code_at(TOTP_SECRET, orbitid_core::http::now() / 1000).unwrap();
    assert_switched_factor(&h, "email_code", "totp", &code).await;
}

#[tokio::test]
async fn switching_from_sms_to_backup_code_before_reset_clears_the_prepared_code() {
    let h = harness().await;
    let user_id = seed_flagged(&h).await;
    sqlx::query(
        "INSERT INTO phone_numbers (id, user_id, phone, verified, verified_at, \
         reserved_for_second_factor, default_second_factor, created_at, updated_at) \
         VALUES ('idn_p_test', $1, '+15555550100', true, $2, true, true, $2, $2)",
    )
    .bind(&user_id)
    .bind(orbitid_core::http::now())
    .execute(&h.state().pool)
    .await
    .unwrap();
    let codes = orbitid_credentials::generate_backup_codes(1);
    sqlx::query("UPDATE users SET backup_codes = $1 WHERE id = $2")
        .bind(sqlx::types::Json(codes.hashed))
        .bind(user_id)
        .execute(&h.state().pool)
        .await
        .unwrap();
    assert_switched_factor(&h, "phone_code", "backup_code", &codes.plain[0]).await;
}

#[tokio::test]
async fn the_second_factor_comes_before_the_new_password() {
    let h = harness().await;
    let user_id = seed_flagged(&h).await;
    enable_totp(&h, &user_id).await;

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

async fn verify_recovery(h: &Harness, owner: &TestClient) -> Value {
    let (_, recovery) = post(
        owner,
        "/v1/client/sign_ins",
        json!({ "identifier": EMAIL, "strategy": "reset_password_email_code" }),
    )
    .await;
    step(owner, &recovery, "prepare_first_factor", json!({})).await;
    let code = latest_code_for(
        &h.app.app_state(),
        EMAIL,
        Some(EmailTemplate::ResetPasswordCode),
    )
    .expect("reset code");
    let (status, held) = step(
        owner,
        &recovery,
        "attempt_first_factor",
        json!({ "strategy": "reset_password_email_code", "code": code }),
    )
    .await;
    assert_held(status, &held);
    held
}

#[tokio::test]
async fn a_newer_password_is_not_overwritten_by_a_waiting_sign_in() {
    let h = harness().await;
    seed_flagged(&h).await;
    let (_, waiting) = sign_in(&h.client, TEMPORARY).await;
    let third = h.other_browser();
    let (_, waiting_too) = sign_in(&third, TEMPORARY).await;

    // The owner recovers the account elsewhere, which meets the requirement.
    let owner = h.other_browser();
    let recovery = verify_recovery(&h, &owner).await;
    // Recovery may not keep the password the operator knows either.
    let (status, same) = step(
        &owner,
        &recovery,
        "reset_password",
        json!({ "password": TEMPORARY }),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(same["errors"][0]["code"], "form_password_unchanged");
    assert!(still_required(&h).await);
    let (status, recovered) = step(
        &owner,
        &recovery,
        "reset_password",
        json!({ "password": CHOSEN }),
    )
    .await;
    assert_complete(status, &recovered);
    assert!(!still_required(&h).await);

    // Whatever is typed there, even the password just chosen.
    let (status, refused) = step(
        &third,
        &waiting_too,
        "reset_password",
        json!({ "password": CHOSEN }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(refused["errors"][0]["code"], "client_state_invalid");
    let client = third.get("/v1/client", &[]).await.value();
    assert!(client["response"]["sign_in"].is_null(), "{client}");
    let (status, refused) = step(
        &h.client,
        &waiting,
        "reset_password",
        json!({ "password": "Attack3r-pass!" }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(refused["errors"][0]["code"], "client_state_invalid");
    // That attempt is over, and the same browser can begin another.
    let client = h.client.get("/v1/client", &[]).await.value();
    assert!(client["response"]["sign_in"].is_null(), "{client}");
    let (status, value) = sign_in(&h.client, CHOSEN).await;
    assert_complete(status, &value);
}

#[tokio::test]
async fn an_expired_attempt_is_not_offered_again() {
    let h = harness().await;
    seed_flagged(&h).await;
    let (status, held) = sign_in(&h.client, TEMPORARY).await;
    assert_held(status, &held);
    sqlx::query("UPDATE sign_ins SET abandon_at = 1")
        .execute(&h.state().pool)
        .await
        .unwrap();
    let client = h.client.get("/v1/client", &[]).await.value();
    assert!(client["response"]["sign_in"].is_null(), "{client}");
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
        action_complete_redirect_url: Some("http://localhost:3000/welcome".into()),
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
    // Back to the page that asks, not to where a finished sign-in goes.
    let redirect = external_sign_in(&h, "google").await;
    let client = h.client.get("/v1/client", &[]).await.value();
    let id = client["response"]["sign_in"]["id"].as_str().unwrap();
    assert_eq!(
        redirect,
        format!(
            "http://localhost:3000/done?__orbit_status=needs_new_password&__orbit_attempt={id}\
             &redirect_url=http%3A%2F%2Flocalhost%3A3000%2Fwelcome"
        )
    );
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

async fn sign_in_then_deactivate_restricted_sso(h: &Harness) {
    let now = orbitid_core::http::now();
    sqlx::query(
        "INSERT INTO enterprise_connections (id, name, protocol, provider, domains, active, \
         allow_subdomains, allow_idp_initiated, sync_user_attributes, \
         disable_additional_identifications, config, created_at, updated_at) \
         VALUES ('ent_1', 'ent_1', 'oidc', 'custom', '[\"example.com\"]'::jsonb, \
         true, false, false, true, true, '{}'::jsonb, $1, $1)",
    )
    .bind(now)
    .execute(&h.state().pool)
    .await
    .unwrap();

    let redirect = external_sign_in(h, "oidc_ent_1").await;
    assert_eq!(
        redirect,
        "http://localhost:3000/welcome?__orbit_status=complete"
    );
    sqlx::query("UPDATE enterprise_connections SET active = false WHERE id = 'ent_1'")
        .execute(&h.state().pool)
        .await
        .unwrap();
}

#[tokio::test]
async fn enterprise_sso_is_exempt_and_leaves_the_requirement_in_place() {
    let h = harness().await;
    seed_flagged(&h).await;
    sign_in_then_deactivate_restricted_sso(&h).await;
    assert!(still_required(&h).await);

    let browser = h.other_browser();
    let (status, held) = sign_in(&browser, TEMPORARY).await;
    assert_held(status, &held);
    let (status, done) = step(
        &browser,
        &held,
        "reset_password",
        json!({ "password": CHOSEN }),
    )
    .await;
    assert_complete(status, &done);
    assert!(!still_required(&h).await);
    let (status, again) = sign_in(&h.other_browser(), CHOSEN).await;
    assert_complete(status, &again);
}

#[tokio::test]
async fn restricted_sso_still_prevents_adding_a_password_through_recovery() {
    let h = harness().await;
    orbitid_identity::users::create_user(
        h.state(),
        &orbitid_identity::users::CreateUserInput {
            email: Some(EMAIL.into()),
            email_verified: true,
            ..Default::default()
        },
    )
    .await
    .unwrap();
    sign_in_then_deactivate_restricted_sso(&h).await;
    let browser = h.other_browser();
    let recovery = verify_recovery(&h, &browser).await;
    let (status, refused) = step(
        &browser,
        &recovery,
        "reset_password",
        json!({ "password": CHOSEN }),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{refused}");
    assert_eq!(refused["errors"][0]["code"], "not_allowed_access");
    assert_eq!(count(&h, "SELECT count(password_hash) FROM users").await, 0);
}
