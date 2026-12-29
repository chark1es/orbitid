mod common;

use axum::http::StatusCode;
use common::{error_code, setup, Harness};
use serde_json::json;

async fn organization(h: &Harness, name: &str) -> String {
    let org = h.post("/v1/organizations", json!({ "name": name })).await;
    assert_eq!(org.status, StatusCode::OK, "{}", org.text());
    org.value()["id"].as_str().unwrap().to_owned()
}

#[tokio::test]
async fn organization_menus_and_writes_respect_role_ownership() {
    let h = setup().await;
    let a = organization(&h, "Alpha").await;
    let b = organization(&h, "Beta").await;
    let user = h
        .create_user(json!({"email_address":["local@example.com"], "password":"Sup3r-secret!"}))
        .await;
    let local = h
        .post(
            "/v1/roles",
            json!({"key":"org:local", "name":"Local", "organization_id":a}),
        )
        .await;
    assert_eq!(local.status, StatusCode::OK, "{}", local.text());
    assert_eq!(local.value()["organization_id"], a);
    let shared = h
        .post("/v1/roles", json!({"key":"org:shared", "name":"Shared"}))
        .await;
    assert_eq!(shared.value()["organization_id"], json!(null));

    for (id, expected) in [(&a, 4), (&b, 3)] {
        let path = format!("/v1/organizations/{id}/roles");
        let list = h.get(&path).await.value();
        let rows = list["data"].as_array().unwrap();
        assert_eq!(rows.len(), expected);
        assert!(rows.iter().all(|row| row["scope"] == "organization"));
        for key in ["org:admin", "org:member", "org:shared"] {
            assert!(rows
                .iter()
                .any(|row| row["key"] == key && row["organization_id"].is_null()));
        }
        assert_eq!(rows.iter().any(|row| row["key"] == "org:local"), id == &a);
        let page = h.get(&format!("{path}?limit=1")).await.value();
        assert_eq!(page["total_count"], expected);
    }

    let member = json!({"user_id":user["id"], "role":"org:local"});
    let other = format!("/v1/organizations/{b}/memberships");
    let denied = h.post(&other, member.clone()).await;
    assert_eq!(denied.status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(error_code(&denied).as_deref(), Some("org_role_not_found"));
    assert_eq!(
        h.post(&format!("/v1/organizations/{a}/memberships"), member)
            .await
            .status,
        StatusCode::OK
    );
    assert_eq!(
        h.post(&other, json!({"user_id":user["id"], "role":"org:shared"}))
            .await
            .status,
        StatusCode::OK
    );
    let update = h
        .patch(
            &format!("{other}/{}", user["id"].as_str().unwrap()),
            json!({"role":"org:local"}),
        )
        .await;
    assert_eq!(update.status, StatusCode::UNPROCESSABLE_ENTITY);
    let invite = h
        .post(
            &format!("/v1/organizations/{b}/invitations"),
            json!({"email_address":"invite@example.com","role":"org:local"}),
        )
        .await;
    assert_eq!(invite.status, StatusCode::UNPROCESSABLE_ENTITY);

    for field in ["creatorRole", "defaultRole"] {
        let settings = h
            .patch("/v1/instance", json!({"organizations":{field:"org:local"}}))
            .await;
        assert_eq!(settings.status, StatusCode::UNPROCESSABLE_ENTITY);
    }
    // Narrowing cannot strand a member. A normal edit preserves the owner.
    assert_eq!(
        h.patch("/v1/roles/org:shared", json!({"organization_id":a}))
            .await
            .status,
        StatusCode::UNPROCESSABLE_ENTITY
    );
    let edit = h
        .patch("/v1/roles/org:local", json!({"name":"Renamed"}))
        .await;
    assert_eq!(edit.value()["organization_id"], a);
    assert_eq!(
        h.delete(&format!("/v1/organizations/{a}")).await.status,
        StatusCode::OK
    );
    assert_eq!(
        h.get("/v1/roles/org:local").await.status,
        StatusCode::NOT_FOUND
    );
    assert_eq!(h.get("/v1/roles/org:shared").await.status, StatusCode::OK);
}

#[tokio::test]
async fn operators_can_restrict_legacy_roles_without_orphaning_invitations_or_defaults() {
    let h = setup().await;
    let a = organization(&h, "Alpha").await;
    let b = organization(&h, "Beta").await;
    for body in [
        json!({"key":"org:unknown","name":"Unknown","organization_id":"org_missing"}),
        json!({"key":"app:local","name":"Local","organization_id":a}),
        json!({"key":"org:creator","name":"Creator","organization_id":a,"is_creator_eligible":true}),
    ] {
        assert_eq!(
            h.post("/v1/roles", body).await.status,
            StatusCode::UNPROCESSABLE_ENTITY
        );
    }
    let path = "/v1/roles/org:legacy";
    assert_eq!(
        h.post("/v1/roles", json!({"key":"org:legacy","name":"Legacy"}))
            .await
            .status,
        StatusCode::OK
    );
    assert_eq!(
        h.patch(
            "/v1/instance",
            json!({"organizations":{"defaultRole":"org:legacy"}})
        )
        .await
        .status,
        StatusCode::OK
    );
    assert_eq!(
        h.patch(path, json!({"organization_id":a})).await.status,
        StatusCode::UNPROCESSABLE_ENTITY
    );
    assert_eq!(
        h.patch(
            "/v1/instance",
            json!({"organizations":{"defaultRole":"org:member"}})
        )
        .await
        .status,
        StatusCode::OK
    );
    let invite = h
        .post(
            &format!("/v1/organizations/{a}/invitations"),
            json!({"email_address":"invite@example.com","role":"org:legacy"}),
        )
        .await;
    assert_eq!(invite.status, StatusCode::OK, "{}", invite.text());
    assert_eq!(
        h.patch(path, json!({"organization_id":b})).await.status,
        StatusCode::UNPROCESSABLE_ENTITY
    );
    let restricted = h.patch(path, json!({"organization_id":a})).await;
    assert_eq!(restricted.value()["organization_id"], a);
    assert_eq!(
        h.patch(path, json!({"is_creator_eligible":true}))
            .await
            .status,
        StatusCode::UNPROCESSABLE_ENTITY
    );
    let shared = h.patch(path, json!({"organization_id":null})).await;
    assert_eq!(shared.status, StatusCode::OK);
    assert!(shared.value()["organization_id"].is_null());
}

#[tokio::test]
async fn historical_invites_neither_block_restriction_nor_show_the_new_private_name() {
    let h = setup().await;
    let a = organization(&h, "Alpha").await;
    let b = organization(&h, "Beta").await;
    let path = format!("/v1/organizations/{a}/invitations");
    let role = h
        .post("/v1/roles", json!({"key": "org:former", "name": "Former"}))
        .await;
    assert_eq!(role.status, StatusCode::OK);
    let expired = h
        .post(
            &path,
            json!({
                "email_address": "expired@example.com", "role": "org:former", "expires_at": 1
            }),
        )
        .await
        .value();
    assert_eq!(expired["status"], "expired");
    let pending = h
        .post(
            &path,
            json!({
                "email_address": "revoked@example.com", "role": "org:former"
            }),
        )
        .await
        .value();
    let revoke = format!("{path}/{}/revoke", pending["id"].as_str().unwrap());
    assert_eq!(h.post_empty(&revoke).await.status, StatusCode::OK);

    let changed = h
        .patch(
            "/v1/roles/org:former",
            json!({
                "organization_id": b, "name": "Beta only"
            }),
        )
        .await;
    assert_eq!(changed.status, StatusCode::OK, "{}", changed.text());
    let page = h.get(&path).await.value();
    assert_eq!(page["total_count"], 2);
    for row in page["data"].as_array().unwrap() {
        assert_eq!(row["role_name"], "org:former");
        let single = h
            .get(&format!("{path}/{}", row["id"].as_str().unwrap()))
            .await
            .value();
        assert_eq!(single["role_name"], "org:former");
    }
    assert_eq!(
        h.delete("/v1/roles/org:former").await.status,
        StatusCode::OK
    );
}

#[tokio::test]
async fn selecting_a_global_default_and_restricting_it_cannot_both_commit() {
    let h = setup().await;
    let a = organization(&h, "Alpha").await;
    for field in ["creatorRole", "defaultRole"] {
        let key = format!("org:{}", field.to_lowercase());
        let role = h.post("/v1/roles", json!({"key":key, "name":field})).await;
        assert_eq!(role.status, StatusCode::OK);
        let path = format!("/v1/roles/{key}");
        let (selection, restriction) = tokio::join!(
            h.patch("/v1/instance", json!({"organizations":{field:key}})),
            h.patch(&path, json!({"organization_id":a})),
        );
        assert!(
            matches!(
                (selection.status, restriction.status),
                (StatusCode::OK, StatusCode::UNPROCESSABLE_ENTITY)
                    | (StatusCode::UNPROCESSABLE_ENTITY, StatusCode::OK)
            ),
            "selection {} restriction {}",
            selection.text(),
            restriction.text()
        );
        let selected = h.get("/v1/instance").await.value()["organizations"][field] == key;
        let is_shared = h.get(&path).await.value()["organization_id"].is_null();
        assert_eq!(selected, is_shared);
    }
}
