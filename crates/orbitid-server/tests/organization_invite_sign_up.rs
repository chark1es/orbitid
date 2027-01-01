//! An organization invitation admits a newcomer whatever the sign-up mode:
//! from the emailed link to the membership, over HTTP. Whoever may manage an
//! organization's members decides who joins, so an instance invitation is not
//! needed on top.

mod common;

use axum::http::StatusCode;
use common::*;
use orbitid_core::testing::{TestClient, TestResponse};
use orbitid_fapi_auth::external::{handle_external_identity, ExternalIdentityFlow};
use orbitid_identity::external_identity::ExternalProfile;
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

    async fn revoke(&self, invitation_id: &str) {
        let path = format!(
            "/v1/client/organizations/{}/invitations/{invitation_id}/revoke",
            self.org_id
        );
        assert_ok(&self.owner.post(&path, None, &[]).await);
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
    let attempted = enter_code(e2e, browser, id, email).await;
    assert_ok(&attempted);
    attempted.value()["response"].clone()
}

async fn enter_code(e2e: &E2e, browser: &TestClient, id: &str, email: &str) -> TestResponse {
    let path = format!("/v1/client/sign_ups/{id}");
    let body = json!({ "strategy": "email_code" });
    let prepared = browser
        .post(&format!("{path}/prepare_verification"), Some(body), &[])
        .await;
    assert_ok(&prepared);
    let code = latest_code_for(e2e.state(), email, None).expect("code");
    let body = json!({ "strategy": "email_code", "code": code });
    browser
        .post(&format!("{path}/attempt_verification"), Some(body), &[])
        .await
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
    acme.revoke(&invitation_id).await;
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
async fn revoking_stops_a_sign_up_that_waits_for_its_code() {
    let acme = acme().await;
    for (mode, finishes) in [("restricted", false), ("waitlist", false), ("public", true)] {
        configure(&acme.e2e, json!({ "signUp": { "mode": mode } })).await;
        let email = format!("{mode}@acme.test");
        let (invitation_id, ticket) = acme.invited(&email).await;
        let browser = acme.e2e.browser();
        let created = start(&browser, &email, Some(&ticket)).await;
        assert_ok(&created);
        let id = created.value()["response"]["id"]
            .as_str()
            .unwrap()
            .to_string();
        acme.revoke(&invitation_id).await;

        let answer = enter_code(&acme.e2e, &browser, &id, &email).await;
        let accounts: i64 =
            sqlx::query_scalar("SELECT count(*) FROM email_addresses WHERE email = $1")
                .bind(&email)
                .fetch_one(&acme.e2e.state().pool)
                .await
                .unwrap();
        // Anyone may sign up to a public instance, invited or not.
        assert_eq!(answer.status.is_success(), finishes, "{}", answer.text());
        assert_eq!(accounts, i64::from(finishes), "{mode}");
        assert!(!acme.member_emails().await.contains(&email));
    }
}

#[tokio::test]
async fn an_invitation_from_the_backend_api_works_without_the_organizations_feature() {
    let acme = acme().await;
    // The switch hides organizations from users; an operator may still manage them over the API.
    configure(
        &acme.e2e,
        json!({ "signUp": { "mode": "restricted" }, "organizations": { "enabled": false } }),
    )
    .await;
    let email = "api@acme.test";
    let invitation = acme
        .e2e
        .post(
            &format!("/v1/organizations/{}/invitations", acme.org_id),
            json!({ "email_address": email, "role": "org:member" }),
        )
        .await;
    assert_ok(&invitation);
    let link = url::Url::parse(invitation.value()["url"].as_str().expect("url")).unwrap();
    let ticket = query_of(link.as_str())["ticket"].clone();
    let browser = acme.e2e.browser();
    let created = start(&browser, email, Some(&ticket)).await;
    assert_ok(&created);
    let created = created.value();
    let id = created["response"]["id"].as_str().unwrap();
    let done = verify_email(&acme.e2e, &browser, id, email).await;
    assert_eq!(done["status"], "complete");
    assert!(acme.member_emails().await.contains(&email.to_string()));
}

#[tokio::test]
async fn an_unverified_account_is_led_to_sign_in_when_sign_up_would_refuse_it() {
    let acme = acme().await;
    configure(
        &acme.e2e,
        json!({ "attributes": { "emailAddress": { "verifyAtSignUp": false } } }),
    )
    .await;
    let email = "unverified@acme.test";
    assert_ok(&start(&acme.e2e.browser(), email, None).await);
    assert_ok(&acme.invite(&acme.owner, email).await);
    let mail = latest_email(
        acme.e2e.state(),
        email,
        Some(EmailTemplate::OrganizationInvitation),
    )
    .expect("invitation email");
    let link = url::Url::parse(mail.vars["invitation_url"].as_str().unwrap()).unwrap();
    let landed = acme
        .e2e
        .browser()
        .get(&format!("{}?{}", link.path(), link.query().unwrap()), &[])
        .await;
    assert_eq!(
        url::Url::parse(&location(&landed)).unwrap().path(),
        "/sign-in"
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

/// The rules hold when the account is created, however the sign-up got there: a
/// provider sign-up stores what it was sent before the provider has answered.
#[tokio::test]
async fn no_sign_up_gets_around_the_restrictions() {
    let acme = acme().await;
    configure(
        &acme.e2e,
        json!({
            "attributes": { "username": { "enabled": true } },
            "social": { "google": { "enabled": true, "clientId": "id", "clientSecret": "secret" } }
        }),
    )
    .await;
    for (name, settings) in [
        ("restricted", json!({ "signUp": { "mode": "restricted" } })),
        ("waitlist", json!({ "signUp": { "mode": "waitlist" } })),
        (
            "allowlist",
            json!({ "signUp": { "mode": "public" }, "restrictions": { "allowlistEnabled": true } }),
        ),
        (
            "blocklist",
            json!({ "restrictions": { "allowlistEnabled": false, "blocklistEnabled": true } }),
        ),
    ] {
        configure(&acme.e2e, settings).await;
        let email = format!("{name}@stranger.test");
        if name == "blocklist" {
            let entry = json!({ "identifier": email });
            assert_ok(&acme.e2e.post("/v1/blocklist_identifiers", entry).await);
        }
        for (strategy, status) in [
            ("oauth_nope", StatusCode::BAD_REQUEST),
            ("oauth_google", StatusCode::OK),
        ] {
            let browser = acme.e2e.browser();
            browser.get("/v1/client", &[]).await;
            let body =
                json!({ "strategy": strategy, "email_address": email, "password": PASSWORD });
            let started = browser.post("/v1/client/sign_ups", Some(body), &[]).await;
            assert_eq!(started.status, status, "{name}: {}", started.text());
            let client = browser.get("/v1/client", &[]).await.value();
            let sign_up = &client["response"]["sign_up"];
            if sign_up["email_address"].is_string() {
                let id = sign_up["id"].as_str().unwrap();
                let answer = enter_code(&acme.e2e, &browser, id, &email).await;
                assert_eq!(
                    answer.status,
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "{name}: {}",
                    answer.text()
                );
            } else {
                assert_eq!(strategy, "oauth_nope");
            }
        }
        let accounts: i64 =
            sqlx::query_scalar("SELECT count(*) FROM email_addresses WHERE email = $1")
                .bind(&email)
                .fetch_one(&acme.e2e.state().pool)
                .await
                .unwrap();
        assert_eq!(accounts, 0, "{name}");
    }

    // A provider that is not on changes nothing, not even the attempt under way.
    configure(
        &acme.e2e,
        json!({ "restrictions": { "blocklistEnabled": false } }),
    )
    .await;
    let browser = acme.e2e.browser();
    let email = "under-way@stranger.test";
    let started = start(&browser, email, None).await;
    assert_ok(&started);
    let body = json!({ "strategy": "oauth_nope" });
    let refused = browser.post("/v1/client/sign_ups", Some(body), &[]).await;
    assert_eq!(refused.status, StatusCode::BAD_REQUEST);
    let id = started.value()["response"]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let done = verify_email(&acme.e2e, &browser, &id, email).await;
    assert_eq!(done["status"], "complete");

    // An account without an address is no exception.
    configure(
        &acme.e2e,
        json!({
            "signUp": { "mode": "restricted" },
            "attributes": { "emailAddress": { "required": false } }
        }),
    )
    .await;
    let body = json!({ "username": "stranger", "password": PASSWORD });
    let browser = acme.e2e.browser();
    assert_refused(
        &browser.post("/v1/client/sign_ups", Some(body), &[]).await,
        "sign_up_restricted",
    );
}

/// The provider knows the person but shares no address. An invitee has one all
/// the same, and verifies it; a stranger has to name one, which is refused. That
/// holds whether or not the instance asks everybody for an address.
#[tokio::test]
async fn a_provider_without_an_address_is_no_obstacle_to_an_invitee() {
    let acme = acme().await;
    for (email_required, kind) in [
        (true, "sign_in"),
        (false, "sign_in"),
        (true, "sign_up"),
        (false, "sign_up"),
    ] {
        configure(
            &acme.e2e,
            json!({
                "signUp": { "mode": "restricted" },
                "attributes": { "emailAddress": { "required": email_required } }
            }),
        )
        .await;
        let email = format!("quiet-{kind}-{email_required}@acme.test");
        let (invitation_id, ticket) = acme.invited(&email).await;
        for ticket in [None, Some(&ticket)] {
            let browser = acme.e2e.browser();
            let (id, missing) =
                provider_without_address(&acme, &browser, kind, ticket, &invitation_id).await;
            assert!(missing.contains(&"password".to_string()), "{missing:?}");
            let path = format!("/v1/client/sign_ups/{id}");
            if ticket.is_none() {
                let body = json!({ "email_address": email });
                let named = browser.patch(&path, Some(body), &[]).await;
                assert_refused(&named, "sign_up_restricted");
                let body = json!({ "password": PASSWORD });
                let answer = browser.patch(&path, Some(body), &[]).await.value();
                assert_ne!(answer["response"]["status"], "complete", "{answer}");
                continue;
            }
            // Nothing but the password is asked for: the address is known.
            assert_eq!(missing, ["password"]);
            let body = json!({ "password": PASSWORD });
            let named = browser.patch(&path, Some(body), &[]).await;
            assert_ok(&named);
            assert_eq!(named.value()["response"]["status"], "missing_requirements");
            let done = verify_email(&acme.e2e, &browser, &id, &email).await;
            assert_eq!(done["status"], "complete");
            assert!(acme.member_emails().await.contains(&email));
        }
    }
}

/// What somebody typed into the sign-up form counts when it adopts a provider
/// account, except for an address the provider knows better.
#[tokio::test]
async fn a_transferred_sign_up_keeps_what_was_typed() {
    let acme = acme().await;
    for required in [true, false] {
        configure(
            &acme.e2e,
            json!({ "attributes": {
                "password": { "required": required },
                "emailAddress": { "required": required }
            } }),
        )
        .await;
        for shared in [true, false] {
            let browser = acme.e2e.browser();
            let client = browser.get("/v1/client", &[]).await.value();
            let flow = ExternalIdentityFlow {
                client_id: client["response"]["id"].as_str().unwrap().to_string(),
                kind: "sign_in".into(),
                owner_id: None,
                user_id: None,
                redirect_url: "http://localhost:3000/form".into(),
                action_complete_redirect_url: None,
                trusted_device_token: None,
            };
            let known = format!("known-{required}@adopt.test");
            let typed = format!("typed-{required}-{shared}@adopt.test");
            let profile = ExternalProfile {
                provider: "github".into(),
                provider_user_id: orbitid_core::crypto::random_token(8),
                email: shared.then(|| known.clone()),
                email_verified: shared.then_some(true),
                ..Default::default()
            };
            handle_external_identity(acme.e2e.state(), &flow, &profile)
                .await
                .unwrap();
            let body = json!({ "transfer": true, "email_address": typed, "password": PASSWORD });
            let transferred = browser.post("/v1/client/sign_ups", Some(body), &[]).await;
            assert_ok(&transferred);
            let mut sign_up = transferred.value()["response"].clone();
            let email = if shared { known } else { typed };
            assert_eq!(sign_up["email_address"], email.as_str());
            if !shared {
                let id = sign_up["id"].as_str().unwrap().to_string();
                sign_up = verify_email(&acme.e2e, &browser, &id, &email).await;
            }
            assert_eq!(sign_up["status"], "complete", "{sign_up}");
            let has_password: bool = sqlx::query_scalar(
                "SELECT u.password_hash IS NOT NULL FROM users u \
                 JOIN email_addresses e ON e.user_id = u.id WHERE e.email = $1",
            )
            .bind(&email)
            .fetch_one(&acme.e2e.state().pool)
            .await
            .unwrap();
            assert!(has_password);
        }
    }
}

/// Comes back from a provider that shares no address, on a sign-in that is then
/// transferred or on a sign-up. Returns the sign-up and what it still asks for.
async fn provider_without_address(
    acme: &Acme,
    browser: &TestClient,
    kind: &str,
    ticket: Option<&String>,
    invitation_id: &str,
) -> (String, Vec<String>) {
    let client = browser.get("/v1/client", &[]).await.value();
    let mut flow = ExternalIdentityFlow {
        client_id: client["response"]["id"].as_str().unwrap().to_string(),
        kind: kind.into(),
        owner_id: None,
        user_id: None,
        redirect_url: "http://localhost:3000/form".into(),
        action_complete_redirect_url: None,
        trusted_device_token: None,
    };
    if kind == "sign_up" {
        // As the provider button leaves it behind: a sign-up that names nobody.
        let id = orbitid_core::ids::new_id(orbitid_core::ids::id_prefix::SIGN_UP);
        sqlx::query(
            "INSERT INTO sign_ups (id, client_id, status, fields, unsafe_metadata, \
             verifications, org_invitation_id, abandon_at, created_at, updated_at) \
             VALUES ($1,$2,'missing_requirements','{}','{}','{}',$3,$4,1,1)",
        )
        .bind(&id)
        .bind(&flow.client_id)
        .bind(ticket.map(|_| invitation_id))
        .bind(orbitid_core::http::now() + 60_000)
        .execute(&acme.e2e.state().pool)
        .await
        .unwrap();
        flow.owner_id = Some(id);
    }
    let profile = ExternalProfile {
        provider: "github".into(),
        provider_user_id: orbitid_core::crypto::random_token(8),
        ..Default::default()
    };
    handle_external_identity(acme.e2e.state(), &flow, &profile)
        .await
        .unwrap();
    let sign_up = if kind == "sign_up" {
        browser.get("/v1/client", &[]).await.value()["response"]["sign_up"].clone()
    } else {
        let mut body = json!({ "transfer": true });
        if let Some(ticket) = ticket {
            body["ticket"] = json!(ticket);
        }
        let transferred = browser.post("/v1/client/sign_ups", Some(body), &[]).await;
        assert_ok(&transferred);
        transferred.value()["response"].clone()
    };
    let missing = sign_up["missing_fields"]
        .as_array()
        .unwrap()
        .iter()
        .map(|field| field.as_str().unwrap().to_string())
        .collect();
    (sign_up["id"].as_str().unwrap().to_string(), missing)
}
