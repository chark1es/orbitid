//! An organization invitation admits a newcomer whatever the sign-up mode:
//! from the emailed link to the membership, over HTTP. Whoever may manage an
//! organization's members decides who joins, so an instance invitation is not
//! needed on top.

mod common;

use axum::http::StatusCode;
use common::*;
use orbitid_core::testing::{TestClient, TestResponse};
use orbitid_platform::mail::{latest_code_for, latest_email, EmailTemplate};
use serde_json::{json, Value};

const PASSWORD: &str = "Sup3r-secret!";

struct Acme {
    e2e: E2e,
    owner: TestClient,
    org_id: String,
}

/// An organization with its admin signed in; sign-up is still public.
async fn acme() -> Acme {
    let e2e = E2e::new().await;
    configure(&e2e, json!({ "organizations": { "enabled": true } })).await;
    let owner = e2e.browser();
    sign_up(&e2e, &owner, "owner@acme.test", PASSWORD).await;
    let org = owner
        .post(
            "/v1/client/organizations",
            Some(json!({ "name": "Acme" })),
            &[],
        )
        .await;
    assert_ok(&org);
    let org_id = org.value()["response"]["id"].as_str().unwrap().to_string();
    Acme { e2e, owner, org_id }
}

async fn configure(e2e: &E2e, patch: Value) {
    e2e.state().settings.update(patch).await.expect("settings");
}

impl Acme {
    async fn invite(&self, by: &TestClient, email: &str) -> TestResponse {
        by.post(
            &format!("/v1/client/organizations/{}/invitations", self.org_id),
            Some(json!({ "email_address": email })),
            &[],
        )
        .await
    }

    /// Invites `email`, opens the emailed link signed out and returns the
    /// invitation's id with the ticket the sign-up page receives.
    async fn invited(&self, email: &str) -> (String, String) {
        let invitation = self.invite(&self.owner, email).await;
        assert_ok(&invitation);
        let mail = latest_email(
            self.e2e.state(),
            email,
            Some(EmailTemplate::OrganizationInvitation),
        )
        .expect("invitation email");
        let link = url::Url::parse(mail.vars["invitation_url"].as_str().unwrap()).unwrap();
        let landed = self
            .e2e
            .browser()
            .get(&format!("{}?{}", link.path(), link.query().unwrap()), &[])
            .await;
        assert_eq!(landed.status, StatusCode::FOUND, "{}", landed.text());
        let page = location(&landed);
        assert_eq!(url::Url::parse(&page).unwrap().path(), "/sign-up");
        let query = query_of(&page);
        assert_eq!(query["identifier"], email);
        (
            invitation.value()["response"]["id"]
                .as_str()
                .unwrap()
                .to_string(),
            query["__orbit_ticket"].clone(),
        )
    }

    async fn member_emails(&self) -> Vec<String> {
        sqlx::query_scalar(
            "SELECT e.email FROM organization_memberships m \
             JOIN email_addresses e ON e.user_id = m.user_id \
             WHERE m.organization_id = $1 ORDER BY e.email",
        )
        .bind(&self.org_id)
        .fetch_all(&self.e2e.state().pool)
        .await
        .unwrap()
    }
}

async fn start(browser: &TestClient, email: &str, ticket: Option<&str>) -> TestResponse {
    let mut body = json!({ "email_address": email, "password": PASSWORD });
    if let Some(ticket) = ticket {
        body["ticket"] = json!(ticket);
    }
    browser.post("/v1/client/sign_ups", Some(body), &[]).await
}

fn assert_refused(response: &TestResponse, code: &str) {
    assert_eq!(
        response.status,
        StatusCode::UNPROCESSABLE_ENTITY,
        "{}",
        response.text()
    );
    assert_eq!(response.value()["errors"][0]["code"], code);
}

async fn verify_email(e2e: &E2e, browser: &TestClient, id: &str, email: &str) -> Value {
    let path = format!("/v1/client/sign_ups/{id}");
    let body = json!({ "strategy": "email_code" });
    let prepared = browser
        .post(&format!("{path}/prepare_verification"), Some(body), &[])
        .await;
    assert_ok(&prepared);
    let code = latest_code_for(e2e.state(), email, None).expect("code");
    let body = json!({ "strategy": "email_code", "code": code });
    let attempted = browser
        .post(&format!("{path}/attempt_verification"), Some(body), &[])
        .await;
    assert_ok(&attempted);
    attempted.value()["response"].clone()
}

#[tokio::test]
async fn an_invited_newcomer_joins_while_sign_up_is_closed() {
    let acme = acme().await;
    for (settings, refusal, email) in [
        (
            json!({ "signUp": { "mode": "restricted" } }),
            "sign_up_restricted",
            "restricted@acme.test",
        ),
        (
            json!({ "signUp": { "mode": "waitlist" } }),
            "sign_up_restricted_waitlist",
            "waitlist@acme.test",
        ),
        (
            json!({ "signUp": { "mode": "public" }, "restrictions": { "allowlistEnabled": true } }),
            "sign_up_restricted",
            "allowlist@acme.test",
        ),
    ] {
        configure(&acme.e2e, settings).await;
        let (_, ticket) = acme.invited(email).await;
        let browser = acme.e2e.browser();

        // The link is what admits, and only the address it was sent to.
        assert_refused(&start(&browser, email, None).await, refusal);
        assert_refused(
            &start(&browser, "other@acme.test", Some(&ticket)).await,
            "form_param_value_invalid",
        );

        let created = start(&browser, email, Some(&ticket)).await;
        assert_ok(&created);
        let sign_up = created.value()["response"].clone();
        assert_eq!(sign_up["status"], "missing_requirements", "{email}");
        assert!(!acme.member_emails().await.contains(&email.to_string()));

        // Joining still takes the code sent to that address.
        let id = sign_up["id"].as_str().unwrap();
        let done = verify_email(&acme.e2e, &browser, id, email).await;
        assert_eq!(done["status"], "complete");
        assert!(acme.member_emails().await.contains(&email.to_string()));

        assert_refused(
            &start(&acme.e2e.browser(), email, Some(&ticket)).await,
            "ticket_invalid",
        );
        // A plain member may not add people, so cannot admit anyone either.
        let refused = acme.invite(&browser, "friend@acme.test").await;
        assert_eq!(refused.status, StatusCode::FORBIDDEN, "{}", refused.text());
    }
}

#[tokio::test]
async fn the_invitation_keeps_admitting_only_its_address() {
    let acme = acme().await;
    configure(
        &acme.e2e,
        json!({
            "signUp": { "mode": "restricted" },
            "attributes": { "phoneNumber": { "enabled": true } }
        }),
    )
    .await;
    let (invitation_id, ticket) = acme.invited("patch@acme.test").await;
    let browser = acme.e2e.browser();
    let created = start(&browser, "patch@acme.test", Some(&ticket)).await;
    assert_ok(&created);
    let id = created.value()["response"]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let path = format!("/v1/client/sign_ups/{id}");

    // Later steps may add what is missing, but not swap the invited address.
    let swapped = json!({ "email_address": "other@acme.test" });
    assert_refused(
        &browser.patch(&path, Some(swapped), &[]).await,
        "sign_up_restricted",
    );
    let phone = json!({ "phone_number": "+15551234567" });
    assert_ok(&browser.patch(&path, Some(phone.clone()), &[]).await);

    // Revoking closes the door again.
    let revoked = acme
        .owner
        .post(
            &format!(
                "/v1/client/organizations/{}/invitations/{invitation_id}/revoke",
                acme.org_id
            ),
            None,
            &[],
        )
        .await;
    assert_ok(&revoked);
    assert_refused(
        &browser.patch(&path, Some(phone), &[]).await,
        "sign_up_restricted",
    );
    assert_refused(
        &start(&acme.e2e.browser(), "patch@acme.test", Some(&ticket)).await,
        "ticket_invalid",
    );
}

#[tokio::test]
async fn a_blocked_address_stays_out_despite_an_invitation() {
    let acme = acme().await;
    let (_, ticket) = acme.invited("blocked@acme.test").await;
    configure(
        &acme.e2e,
        json!({ "restrictions": { "blocklistEnabled": true } }),
    )
    .await;
    assert_ok(
        &acme
            .e2e
            .post(
                "/v1/blocklist_identifiers",
                json!({ "identifier": "blocked@acme.test" }),
            )
            .await,
    );
    assert_refused(
        &start(&acme.e2e.browser(), "blocked@acme.test", Some(&ticket)).await,
        "identifier_not_allowed_access",
    );
}
