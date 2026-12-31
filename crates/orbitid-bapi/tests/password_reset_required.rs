//! `password_reset_required` on `POST /v1/users`.

mod common;

use axum::http::StatusCode;
use common::setup;
use serde_json::json;

#[tokio::test]
async fn creates_a_user_whose_password_must_be_replaced() {
    let harness = setup().await;
    let created = harness
        .post(
            "/v1/users",
            json!({
                "email_address": ["temp@example.com"],
                "password": "Temp0rary-pass!",
                "password_reset_required": true,
            }),
        )
        .await;
    assert_eq!(created.status, StatusCode::OK, "{}", created.text());
    let user = created.value();
    assert_eq!(user["password_reset_required"], json!(true));

    let id = user["id"].as_str().unwrap();
    let read = harness.get(&format!("/v1/users/{id}")).await.value();
    assert_eq!(read["password_reset_required"], json!(true));
}

#[tokio::test]
async fn is_off_unless_asked_for() {
    let harness = setup().await;
    let created = harness
        .post(
            "/v1/users",
            json!({ "email_address": ["plain@example.com"], "password": "Sup3r-secret!" }),
        )
        .await;
    assert_eq!(created.status, StatusCode::OK, "{}", created.text());
    assert_eq!(created.value()["password_reset_required"], json!(false));
}

#[tokio::test]
async fn needs_a_password_to_replace() {
    let harness = setup().await;
    let refused = harness
        .post(
            "/v1/users",
            json!({
                "email_address": ["none@example.com"],
                "skip_password_requirement": true,
                "password_reset_required": true,
            }),
        )
        .await;
    assert_eq!(refused.status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        refused.value()["errors"][0]["meta"]["param_name"],
        json!("password")
    );
}
