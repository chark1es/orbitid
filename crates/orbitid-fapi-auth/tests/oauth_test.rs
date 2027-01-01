//! Ported from `test/federation/oauth.test.ts` and
//! `test/security/provider-email-trust.test.ts` (flow level).

mod common;

use axum::http::StatusCode;
use common::{harness_with, invite, seed_user};
use orbitid_core::config::EnvOverrides;
use orbitid_federation::test_support::oidc::OidcUser;
use orbitid_federation::test_support::{start_oidc_server, OidcServerOptions};

struct Provider {
    server: orbitid_federation::test_support::OidcTestServer,
    harness: common::Harness,
}

async fn provider(user: OidcUser) -> Provider {
    provider_with(user, EnvOverrides::default()).await
}

async fn provider_with(user: OidcUser, overrides: EnvOverrides) -> Provider {
    let server = start_oidc_server(OidcServerOptions {
        client_id: "test-client".into(),
        client_secret: "test-secret".into(),
        user,
        code: "test-code".into(),
    })
    .await
    .expect("oidc server");
    let harness = harness_with(EnvOverrides {
        allow_private_networks: Some(true),
        ..overrides
    })
    .await;
    harness
        .state()
        .settings
        .update(serde_json::json!({
            "social": {
                "custom_mock": {
                    "enabled": true,
                    "clientId": "test-client",
                    "clientSecret": "test-secret",
                    "protocol": "oidc",
                    "discoveryUrl": format!("{}/.well-known/openid-configuration", server.issuer),
                    "pkce": true,
                    "authenticatableAtSignIn": true,
                }
            }
        }))
        .await
        .expect("configure provider");
    Provider { server, harness }
}

/// Runs the IdP's authorization endpoint (PKCE/nonce binding) and returns the
/// `code`/`state` the callback would receive.
async fn authorize(provider: &Provider, authorization_url: &str) -> (String, String) {
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap();
    let response = client.get(authorization_url).send().await.unwrap();
    assert!(
        response.status().is_redirection(),
        "authorize returned {}",
        response.status()
    );
    let location = response
        .headers()
        .get("location")
        .unwrap()
        .to_str()
        .unwrap()
        .to_string();
    let url = url::Url::parse(&location).unwrap();
    let mut code = None;
    let mut state = None;
    for (key, value) in url.query_pairs() {
        if key == "code" {
            code = Some(value.into_owned());
        } else if key == "state" {
            state = Some(value.into_owned());
        }
    }
    let _ = &provider.server;
    (code.expect("code"), state.expect("state"))
}

#[tokio::test]
async fn oauth_sign_in_links_an_existing_verified_account() {
    let provider = provider(OidcUser::default()).await;
    let h = &provider.harness;
    seed_user(h, "ada@acme.test", "Sup3r-secret!").await;

    let created = h
        .client
        .post(
            "/v1/client/sign_ins",
            Some(serde_json::json!({
                "strategy": "oauth_custom_mock",
                "redirect_url": "http://localhost:3000/after",
            })),
            &[],
        )
        .await;
    assert_eq!(created.status, StatusCode::OK, "{}", created.text());
    let value = created.value();
    let authorization_url = value["response"]["first_factor_verification"]
        ["external_verification_redirect_url"]
        .as_str()
        .unwrap()
        .to_string();
    assert!(authorization_url.contains("code_challenge="));

    let (code, state) = authorize(&provider, &authorization_url).await;
    let callback = h
        .client
        .get(
            &format!("/v1/oauth_callback/custom_mock?code={code}&state={state}"),
            &[],
        )
        .await;
    assert_eq!(callback.status, StatusCode::FOUND, "{}", callback.text());
    let location = callback.headers.get("location").unwrap().to_str().unwrap();
    assert!(
        location.contains("__orbit_status=complete"),
        "location: {location}"
    );

    let client = h.client.get("/v1/client", &[]).await.value();
    assert_eq!(client["response"]["sessions"].as_array().unwrap().len(), 1);
    let user = &client["response"]["sessions"][0]["user"];
    assert_eq!(user["email_addresses"][0]["email_address"], "ada@acme.test");
    assert_eq!(user["external_accounts"][0]["provider"], "custom_mock");
}

#[tokio::test]
async fn oauth_callback_requires_the_browser_that_started_the_flow() {
    let provider = provider(OidcUser::default()).await;
    let h = &provider.harness;
    seed_user(h, "ada@acme.test", "Sup3r-secret!").await;
    let created = h
        .client
        .post(
            "/v1/client/sign_ins",
            Some(serde_json::json!({ "strategy": "oauth_custom_mock" })),
            &[],
        )
        .await;
    let authorization_url = created.value()["response"]["first_factor_verification"]
        ["external_verification_redirect_url"]
        .as_str()
        .unwrap()
        .to_string();
    let (code, state) = authorize(&provider, &authorization_url).await;
    let other = h.other_browser();
    let callback = other
        .get(
            &format!("/v1/oauth_callback/custom_mock?code={code}&state={state}"),
            &[],
        )
        .await;
    let location = callback.headers.get("location").unwrap().to_str().unwrap();
    assert!(location.contains("__orbit_error=oauth_callback_error"));
    assert!(location.to_lowercase().contains("different"));
}

#[tokio::test]
async fn an_unverified_provider_email_never_links_to_an_existing_account() {
    let provider = provider(OidcUser {
        email: "ada@acme.test".into(),
        email_verified: false,
        ..Default::default()
    })
    .await;
    let h = &provider.harness;
    seed_user(h, "ada@acme.test", "Sup3r-secret!").await;
    let created = h
        .client
        .post(
            "/v1/client/sign_ins",
            Some(serde_json::json!({
                "strategy": "oauth_custom_mock",
                "redirect_url": "http://localhost:3000/after",
            })),
            &[],
        )
        .await;
    let authorization_url = created.value()["response"]["first_factor_verification"]
        ["external_verification_redirect_url"]
        .as_str()
        .unwrap()
        .to_string();
    let (code, state) = authorize(&provider, &authorization_url).await;
    let callback = h
        .client
        .get(
            &format!("/v1/oauth_callback/custom_mock?code={code}&state={state}"),
            &[],
        )
        .await;
    let location = callback.headers.get("location").unwrap().to_str().unwrap();
    assert!(
        location.contains("__orbit_status=transferable"),
        "location: {location}"
    );
    let client = h.client.get("/v1/client", &[]).await.value();
    assert!(client["response"]["sessions"]
        .as_array()
        .unwrap()
        .is_empty());
    assert_eq!(
        client["response"]["sign_in"]["status"],
        "needs_first_factor"
    );
}

async fn start_custom_flow(h: &common::Harness) -> (String, String) {
    start_custom_flow_with_redirects(h, false, "http://localhost:3000/after", None).await
}

async fn start_custom_flow_with_redirects(
    h: &common::Harness,
    sign_up: bool,
    form: &str,
    complete: Option<&str>,
) -> (String, String) {
    let created = h
        .client
        .post(
            if sign_up {
                "/v1/client/sign_ups"
            } else {
                "/v1/client/sign_ins"
            },
            Some(serde_json::json!({
                "strategy": "oauth_custom_mock",
                "redirect_url": form,
                "action_complete_redirect_url": complete,
            })),
            &[],
        )
        .await;
    assert_eq!(created.status, StatusCode::OK, "{}", created.text());
    let value = created.value();
    let verification = if sign_up {
        &value["response"]["verifications"]["external_account"]
    } else {
        &value["response"]["first_factor_verification"]
    };
    let authorization_url = verification["external_verification_redirect_url"]
        .as_str()
        .unwrap()
        .to_string();
    let state = url::Url::parse(&authorization_url)
        .unwrap()
        .query_pairs()
        .find(|(key, _)| key == "state")
        .map(|(_, value)| value.into_owned())
        .expect("state");
    (authorization_url, state)
}

#[tokio::test]
async fn unknown_or_replayed_callback_state_returns_to_the_home_page() {
    let provider = provider(OidcUser::default()).await;
    let h = &provider.harness;
    h.state()
        .settings
        .update(serde_json::json!({
            "application": { "homeUrl": "http://localhost:3000" }
        }))
        .await
        .unwrap();

    let unknown = h
        .client
        .get("/v1/oauth_callback/custom_mock?code=x&state=bogus", &[])
        .await;
    assert_eq!(unknown.status, StatusCode::FOUND);
    let location = unknown.headers.get("location").unwrap().to_str().unwrap();
    assert!(location.starts_with("http://localhost:3000/"), "{location}");
    assert!(
        location.contains("__orbit_error=oauth_callback_error"),
        "{location}"
    );
    assert!(location.contains("__orbit_error_message="), "{location}");

    let (authorization_url, state) = start_custom_flow(h).await;
    let (code, callback_state) = authorize(&provider, &authorization_url).await;
    let first = h
        .client
        .get(
            &format!("/v1/oauth_callback/custom_mock?code={code}&state={callback_state}"),
            &[],
        )
        .await;
    assert_eq!(first.status, StatusCode::FOUND);
    let set_cookie = first
        .headers
        .get_all("set-cookie")
        .iter()
        .map(|value| value.to_str().unwrap().to_string())
        .collect::<Vec<_>>()
        .join("\n");
    assert!(set_cookie.contains("__orbit_oauth=;"), "{set_cookie}");

    // The state is single-use.
    let replay = h
        .client
        .get(
            &format!("/v1/oauth_callback/custom_mock?code={code}&state={callback_state}"),
            &[],
        )
        .await;
    let location = replay.headers.get("location").unwrap().to_str().unwrap();
    assert!(
        location.contains("__orbit_error=oauth_callback_error"),
        "{location}"
    );
    let _ = state;
}

#[tokio::test]
async fn callback_reports_provider_errors_and_missing_codes() {
    let provider = provider(OidcUser::default()).await;
    let h = &provider.harness;
    let (_, state) = start_custom_flow(h).await;

    let denied = h
        .client
        .get(
            &format!("/v1/oauth_callback/custom_mock?error=access_denied&state={state}"),
            &[],
        )
        .await;
    assert_eq!(denied.status, StatusCode::FOUND);
    let location = denied.headers.get("location").unwrap().to_str().unwrap();
    assert!(
        location.starts_with("http://localhost:3000/after?"),
        "{location}"
    );
    assert!(
        location.contains("__orbit_error_message=access_denied"),
        "{location}"
    );

    let (_, state) = start_custom_flow(h).await;
    let missing = h
        .client
        .get(
            &format!("/v1/oauth_callback/custom_mock?state={state}"),
            &[],
        )
        .await;
    let location = missing.headers.get("location").unwrap().to_str().unwrap();
    assert!(
        location.contains("__orbit_error_message=Missing"),
        "{location}"
    );
}

#[tokio::test]
async fn cancelled_oauth_restores_only_eligible_missing_destinations() {
    let provider = provider(OidcUser::default()).await;
    let h = &provider.harness;
    let link = orbitid_identity::org_shared::invitation_url(h.state(), "inv");
    let accept = format!("{link}&signed_in=1&redirect_url=http%3A%2F%2Flocalhost%3A3000%2F");
    let accept = format!("{accept:x<2018}");
    let proxy = explicit_accept(h, "inv").replace("/v1/client/", "/__orbit/v1/client/");
    assert!(proxy.len() > 2048);
    let direct = long_destination();
    let other = direct.replace("localhost:3000", "localhost:3001");
    for (path, query, complete, expected) in [
        ("/sign-in", "", &accept, Some(accept.as_str())),
        ("/sign-in", "", &proxy, Some(proxy.as_str())),
        ("/sign-up", "", &proxy, None),
        (
            "/sign-up",
            "?__orbit_ticket=inv",
            &proxy,
            Some(proxy.as_str()),
        ),
        ("/sign-in", "", &other, Some(other.as_str())),
        ("/sign-in", "?redirect_url=%2Fkeep", &accept, Some("/keep")),
        ("/sign-up", "", &direct, None),
        ("/sign-up", "?__orbit_ticket=inv", &other, None),
        (
            "/sign-up",
            "?__orbit_ticket=inv&redirect_url=%2Fkeep",
            &direct,
            Some("/keep"),
        ),
        (
            "/sign-up",
            "?__orbit_ticket=inv",
            &direct,
            Some(direct.as_str()),
        ),
    ] {
        let form = format!("http://localhost:3000{path}{query}");
        let (_, state) =
            start_custom_flow_with_redirects(h, path == "/sign-up", &form, Some(complete)).await;
        let denied = h
            .client
            .get(
                &format!("/v1/oauth_callback/custom_mock?error=access_denied&state={state}"),
                &[],
            )
            .await;
        assert_eq!(denied.status, StatusCode::FOUND);
        let url = url::Url::parse(denied.headers["location"].to_str().unwrap()).unwrap();
        assert_eq!(url.path(), path);
        assert_eq!(
            url.query_pairs()
                .any(|(k, v)| k == "__orbit_ticket" && v == "inv"),
            query.contains("__orbit_ticket")
        );
        assert!(url
            .query_pairs()
            .any(|(k, v)| k == "__orbit_error_message" && v == "access_denied"));
        let destinations: Vec<_> = url
            .query_pairs()
            .filter(|(k, _)| k == "redirect_url")
            .map(|(_, v)| v)
            .collect();
        assert_eq!(destinations, expected.as_slice());
    }
}

#[tokio::test]
async fn form_post_callbacks_accept_a_json_body() {
    let provider = provider(OidcUser::default()).await;
    let h = &provider.harness;
    seed_user(h, "ada@acme.test", "Sup3r-secret!").await;
    let (authorization_url, _) = start_custom_flow(h).await;
    let (code, state) = authorize(&provider, &authorization_url).await;

    let callback = h
        .client
        .post(
            "/v1/oauth_callback/custom_mock",
            Some(serde_json::json!({ "code": code, "state": state })),
            &[],
        )
        .await;
    assert_eq!(callback.status, StatusCode::FOUND, "{}", callback.text());
    let location = callback.headers.get("location").unwrap().to_str().unwrap();
    assert!(location.contains("__orbit_status=complete"), "{location}");
}

// Too long to nest in the form URL, even as a relative path.
fn long_destination() -> String {
    format!("{:x<2048}", "http://localhost:3000/welcome?next=/")
}

#[tokio::test]
async fn oauth_sign_up_completes_from_the_callback() {
    let provider = provider(OidcUser::default()).await;
    let h = &provider.harness;
    let ticket = invite(h, "ada@acme.test").await;
    let accept = explicit_accept(h, &ticket);
    let created = h
        .client
        .post(
            "/v1/client/sign_ups",
            Some(serde_json::json!({
                "strategy": "oauth_custom_mock",
                "redirect_url": "http://localhost:3000/after",
                "action_complete_redirect_url": accept,
            })),
            &[],
        )
        .await;
    assert_eq!(created.status, StatusCode::OK, "{}", created.text());
    let value = created.value();
    assert_eq!(
        value["response"]["verifications"]["external_account"]["status"],
        "unverified"
    );
    let authorization_url = value["response"]["verifications"]["external_account"]
        ["external_verification_redirect_url"]
        .as_str()
        .unwrap()
        .to_string();

    let (code, state) = authorize(&provider, &authorization_url).await;
    let callback = h
        .client
        .get(
            &format!("/v1/oauth_callback/custom_mock?code={code}&state={state}"),
            &[],
        )
        .await;
    assert_eq!(callback.status, StatusCode::FOUND, "{}", callback.text());
    let location = callback.headers.get("location").unwrap().to_str().unwrap();
    // The verified provider address satisfies the email requirement; the
    // instance still requires a password, so the sign-up stays open, on the
    // page that can ask for it.
    let state = h.client.get("/v1/client", &[]).await.value();
    let sign_up = &state["response"]["sign_up"];
    let id = sign_up["id"].as_str().unwrap();
    let mut expected = url::Url::parse("http://localhost:3000/after").unwrap();
    expected
        .query_pairs_mut()
        .append_pair("__orbit_status", "missing_requirements")
        .append_pair("__orbit_attempt", id)
        .append_pair("redirect_url", &accept);
    assert_eq!(location, expected.as_str());
    assert_eq!(sign_up["status"], "missing_requirements");
    assert_eq!(sign_up["email_address"], "ada@acme.test");
    assert_eq!(
        sign_up["verifications"]["email_address"]["status"],
        "verified"
    );
    assert_eq!(
        sign_up["verifications"]["external_account"]["status"],
        "verified"
    );
    assert!(sign_up["missing_fields"]
        .as_array()
        .unwrap()
        .iter()
        .any(|field| field == "password"));

    let id = sign_up["id"].as_str().unwrap().to_string();
    let completed = h
        .client
        .patch(
            &format!("/v1/client/sign_ups/{id}"),
            Some(serde_json::json!({ "password": "Sup3r-secret!" })),
            &[],
        )
        .await;
    assert_eq!(completed.status, StatusCode::OK, "{}", completed.text());
    assert_eq!(completed.value()["response"]["status"], "complete");
    let client = h.client.get("/v1/client", &[]).await.value();
    let sessions = client["response"]["sessions"].as_array().unwrap();
    assert_eq!(sessions.len(), 1);
    let user = &sessions[0]["user"];
    assert_eq!(user["email_addresses"][0]["email_address"], "ada@acme.test");
    assert_eq!(user["external_accounts"][0]["provider"], "custom_mock");
    assert_explicit_destination(&provider, &accept).await;
}

#[tokio::test]
async fn a_transferable_oauth_sign_in_feeds_the_transfer_sign_up() {
    let provider = provider(OidcUser::default()).await;
    let h = &provider.harness;
    let created = h
        .client
        .post(
            "/v1/client/sign_ins",
            Some(serde_json::json!({
                "strategy": "oauth_custom_mock",
                "redirect_url": "http://localhost:3000/after",
            })),
            &[],
        )
        .await;
    let authorization_url = created.value()["response"]["first_factor_verification"]
        ["external_verification_redirect_url"]
        .as_str()
        .unwrap()
        .to_string();
    let (code, state) = authorize(&provider, &authorization_url).await;
    let callback = h
        .client
        .get(
            &format!("/v1/oauth_callback/custom_mock?code={code}&state={state}"),
            &[],
        )
        .await;
    let location = callback.headers.get("location").unwrap().to_str().unwrap();
    let state = h.client.get("/v1/client", &[]).await.value();
    let id = state["response"]["sign_in"]["id"].as_str().unwrap();
    assert_eq!(
        location,
        format!("http://localhost:3000/after?__orbit_status=transferable&__orbit_attempt={id}")
    );
    assert_eq!(state["response"]["sign_in"]["status"], "needs_first_factor");
    assert_eq!(
        state["response"]["sign_in"]["first_factor_verification"]["status"],
        "transferable"
    );

    let stale = h
        .client
        .post(
            "/v1/client/sign_ups",
            Some(serde_json::json!({ "transfer": true, "transfer_sign_in_id": "sia_old" })),
            &[],
        )
        .await;
    assert_eq!(stale.status, StatusCode::BAD_REQUEST);
    let transferred = h
        .client
        .post(
            "/v1/client/sign_ups",
            Some(serde_json::json!({ "transfer": true, "transfer_sign_in_id": id })),
            &[],
        )
        .await;
    assert_eq!(transferred.status, StatusCode::OK, "{}", transferred.text());
    let response = &transferred.value()["response"];
    assert_eq!(response["email_address"], "ada@acme.test");
    assert_eq!(response["status"], "missing_requirements");
    assert_eq!(
        response["verifications"]["email_address"]["status"],
        "verified"
    );
    // The transfer profile was consumed from the pending sign-in.
    let pending = h.client.get("/v1/client", &[]).await.value();
    assert_eq!(
        pending["response"]["sign_in"]["first_factor_verification"],
        serde_json::Value::Null
    );

    let id = response["id"].as_str().unwrap().to_string();
    let completed = h
        .client
        .patch(
            &format!("/v1/client/sign_ups/{id}"),
            Some(serde_json::json!({ "password": "Sup3r-secret!" })),
            &[],
        )
        .await;
    assert_eq!(completed.status, StatusCode::OK, "{}", completed.text());
    assert_eq!(completed.value()["response"]["status"], "complete");
    let client = h.client.get("/v1/client", &[]).await.value();
    assert_eq!(client["response"]["sessions"].as_array().unwrap().len(), 1);
    // Completing the sign-up abandons the sign-in it was transferred from.
    assert!(client["response"]["sign_in"].is_null());
}

#[tokio::test]
async fn transfer_without_a_pending_flow_is_refused() {
    let h = common::harness().await;
    let response = h
        .client
        .post(
            "/v1/client/sign_ups",
            Some(serde_json::json!({ "transfer": true })),
            &[],
        )
        .await;
    assert_eq!(response.status, StatusCode::BAD_REQUEST);
    assert_eq!(response.error_codes(), vec!["client_state_invalid"]);
}

#[tokio::test]
async fn callback_rejects_a_different_issuer_before_exchange_and_sanitizes_errors() {
    let provider = provider(OidcUser::default()).await;
    let h = &provider.harness;
    for params in [
        "code=test-code&iss=https://other.example",
        "error=private-provider-details",
    ] {
        let (_, state) = start_custom_flow(h).await;
        let response = h
            .client
            .get(
                &format!("/v1/oauth_callback/custom_mock?{params}&state={state}"),
                &[],
            )
            .await;
        let target = response.headers["location"].to_str().unwrap();
        assert!(target.contains("__orbit_error=oauth_callback_error"));
        assert!(!target.contains("private-provider-details"));
        assert!(provider.server.token_requests().is_empty());
    }
}

#[tokio::test]
async fn connecting_requires_the_starting_user_to_still_be_signed_in() {
    let provider = provider(OidcUser::default()).await;
    let h = &provider.harness;
    let user = seed_user(h, "ada@acme.test", "Sup3r-secret!").await;
    let (url, state) = start_custom_flow(h).await;
    let (code, _) = authorize(&provider, &url).await;
    sqlx::query("UPDATE oauth_states SET flow = flow || jsonb_build_object('kind', 'connect', 'userId', $2::text) WHERE state = $1")
        .bind(&state).bind(&user.user.id).execute(&h.state().pool).await.unwrap();
    let response = h
        .client
        .get(
            &format!("/v1/oauth_callback/custom_mock?code={code}&state={state}"),
            &[],
        )
        .await;
    assert!(response.headers["location"]
        .to_str()
        .unwrap()
        .contains("__orbit_error=client_state_invalid"));
}

#[tokio::test]
async fn ambiguous_callback_does_not_consume_state() {
    let provider = provider(OidcUser::default()).await;
    let h = &provider.harness;
    let (_, state) = start_custom_flow(h).await;
    for suffix in [
        "&code=a&code=b",
        "&state=other",
        "&iss=a&iss=b",
        "&error=denied&code=c",
    ] {
        let res = h
            .client
            .get(
                &format!("/v1/oauth_callback/custom_mock?state={state}{suffix}"),
                &[],
            )
            .await;
        assert!(res.headers["location"]
            .to_str()
            .unwrap()
            .contains("__orbit_error=oauth_callback_error"));
        assert!(provider.server.token_requests().is_empty());
    }
    let res = h
        .client
        .get(
            &format!("/v1/oauth_callback/custom_mock?state={state}&error=access_denied"),
            &[],
        )
        .await;
    assert!(res.headers["location"]
        .to_str()
        .unwrap()
        .contains("__orbit_error_message=access_denied"));
}

fn explicit_accept(h: &common::Harness, ticket: &str) -> String {
    let mut link = url::Url::parse(&orbitid_identity::org_shared::invitation_url(
        h.state(),
        ticket,
    ))
    .unwrap();
    link.query_pairs_mut()
        .append_pair("signed_in", "1")
        .append_pair(
            "redirect_url",
            &format!("{:x<1990}", "http://localhost:3000/explicit/"),
        );
    link.into()
}

#[tokio::test]
async fn oauth_sign_in_keeps_the_explicit_invitation_override_after_cancellation() {
    let provider = provider(OidcUser::default()).await;
    let h = &provider.harness;
    seed_user(h, "ada@acme.test", "Sup3r-secret!").await;
    let ticket = invite(h, "ada@acme.test").await;
    let accept = explicit_accept(h, &ticket);
    assert!(accept.len() > 2048);
    let location = cancel_and_retry_sign_in(&provider, &accept).await;
    assert_explicit_destination(&provider, &location).await;
}

#[tokio::test]
async fn oauth_sign_in_restores_a_long_authorization_url_after_cancellation() {
    let provider = provider(OidcUser::default()).await;
    seed_user(&provider.harness, "ada@acme.test", "Sup3r-secret!").await;
    let destination = format!("{:x<2105}", "http://localhost:3000/oauth/authorize?state=");
    let location = cancel_and_retry_sign_in(&provider, &destination).await;
    assert_eq!(location, format!("{destination}&__orbit_status=complete"));
}

async fn cancel_and_retry_sign_in(provider: &Provider, destination: &str) -> String {
    let h = &provider.harness;
    let form = "http://localhost:3000/sign-in";
    let (_, state) = start_custom_flow_with_redirects(h, false, form, Some(destination)).await;
    let denied = h
        .client
        .get(
            &format!("/v1/oauth_callback/custom_mock?error=access_denied&state={state}"),
            &[],
        )
        .await;
    let retry = url::Url::parse(denied.headers["location"].to_str().unwrap()).unwrap();
    let (_, restored) = retry
        .query_pairs()
        .find(|(key, _)| key == "redirect_url")
        .unwrap();
    assert_eq!(restored, destination);
    let (url, _) = start_custom_flow_with_redirects(h, false, form, Some(&restored)).await;
    let (code, state) = authorize(provider, &url).await;
    let callback = h
        .client
        .get(
            &format!("/v1/oauth_callback/custom_mock?code={code}&state={state}"),
            &[],
        )
        .await;
    let location = callback.headers["location"].to_str().unwrap();
    assert!(location.contains("__orbit_status=complete"), "{location}");
    location.to_owned()
}

async fn assert_explicit_destination(provider: &Provider, location: &str) {
    let h = &provider.harness;
    let account = orbitid_core::testing::TestClient::with_cookie(
        orbitid_fapi_account::router().with_state(h.state().clone()),
        &h.client.cookie_header().unwrap(),
    );
    let accepted = account.get(location, &[]).await;
    assert_eq!(
        accepted.headers["location"],
        format!("{:x<1990}", "http://localhost:3000/explicit/")
    );
    assert_eq!(members(provider).await, 2);
}

/// Starts a provider sign-up with an organization invitation's ticket, sent to
/// `invited`, and returns the callback's answer.
async fn invited_oauth_sign_up(
    provider: &Provider,
    invited: &str,
) -> orbitid_core::testing::TestResponse {
    let h = &provider.harness;
    let ticket = invite(h, invited).await;
    h.state()
        .settings
        .update(serde_json::json!({
            "signUp": { "mode": "restricted" },
            "attributes": { "password": { "required": false } }
        }))
        .await
        .unwrap();
    let created = h
        .client
        .post(
            "/v1/client/sign_ups",
            Some(serde_json::json!({
                "strategy": "oauth_custom_mock",
                "redirect_url": "http://localhost:3000/after",
                "action_complete_redirect_url": long_destination(),
                "ticket": ticket,
            })),
            &[],
        )
        .await;
    assert_eq!(created.status, StatusCode::OK, "{}", created.text());
    let url = created.value()["response"]["verifications"]["external_account"]
        ["external_verification_redirect_url"]
        .as_str()
        .unwrap()
        .to_string();
    let (code, state) = authorize(provider, &url).await;
    h.client
        .get(
            &format!("/v1/oauth_callback/custom_mock?code={code}&state={state}"),
            &[],
        )
        .await
}

async fn members(provider: &Provider) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM organization_memberships")
        .fetch_one(&provider.harness.state().pool)
        .await
        .unwrap()
}

#[tokio::test]
async fn an_invitation_admits_a_restricted_oauth_sign_up_with_its_address() {
    let provider = provider(OidcUser::default()).await;
    let callback = invited_oauth_sign_up(&provider, "ada@acme.test").await;
    let location = callback.headers["location"].to_str().unwrap();
    assert!(location.contains("__orbit_status=complete"), "{location}");
    assert_eq!(members(&provider).await, 2);
}

#[tokio::test]
async fn pending_mfa_keeps_the_full_invitation_destination_on_the_form() {
    let provider = provider(OidcUser::default()).await;
    let h = &provider.harness;
    h.state()
        .settings
        .update(serde_json::json!({
            "attributes": { "authenticatorApp": { "enabled": true } },
            "mfa": { "required": true },
        }))
        .await
        .unwrap();
    let callback = invited_oauth_sign_up(&provider, "ada@acme.test").await;
    assert_eq!(callback.status, StatusCode::FOUND);
    let client = h.client.get("/v1/client", &[]).await.value();
    let id = client["response"]["last_active_session_id"]
        .as_str()
        .unwrap();
    let mut expected = url::Url::parse("http://localhost:3000/after").unwrap();
    expected
        .query_pairs_mut()
        .append_pair("__orbit_status", "complete")
        .append_pair("__orbit_session", id)
        .append_pair("redirect_url", &long_destination());
    assert_eq!(callback.headers["location"], expected.as_str());
}

#[tokio::test]
async fn an_invitation_does_not_admit_a_provider_account_with_another_address() {
    let provider = provider(OidcUser::default()).await;
    let callback = invited_oauth_sign_up(&provider, "grace@acme.test").await;
    let location = callback
        .headers
        .get("location")
        .map(|value| value.to_str().unwrap().to_string())
        .unwrap_or_default();
    assert!(!location.contains("__orbit_status=complete"), "{location}");
    assert!(!location.contains("redirect_url="), "{location}");
    assert_eq!(members(&provider).await, 1);
    let users: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users")
        .fetch_one(&provider.harness.state().pool)
        .await
        .unwrap();
    assert_eq!(users, 1);
}

#[tokio::test]
async fn hosted_and_proxied_social_oauth_binds_and_clears_the_cookie_on_the_callback_path() {
    for (canonical, proxy) in [
        (common::HTTP_CANONICAL, common::HTTPS_PROXY),
        (common::CANONICAL, common::PROXY),
        (common::CANONICAL, common::SAME_ORIGIN_PROXY),
    ] {
        let env = orbitid_core::config::EnvOverrides {
            base_url: Some(canonical.into()),
            proxy_url: Some(proxy.into()),
            ..Default::default()
        };
        let provider = provider_with(OidcUser::default(), env).await;
        let h = &provider.harness;
        seed_user(h, "ada@acme.test", "Sup3r-secret!").await;
        for base in [canonical, proxy] {
            let headers = common::browser_headers(base);
            let browser = h.other_browser();
            let created = browser
                .post(
                    "/v1/client/sign_ins",
                    Some(serde_json::json!({
                        "strategy": "oauth_custom_mock",
                        "redirect_url": format!("{base}/after"),
                    })),
                    &headers,
                )
                .await;
            assert_eq!(created.status, StatusCode::OK, "{}", created.text());
            common::assert_auth_cookie(&created.headers, "__client", base, false);
            common::assert_binding_cookie(&created.headers, base, false);
            let value = created.value();
            let url = value["response"]["first_factor_verification"]
                ["external_verification_redirect_url"]
                .as_str()
                .unwrap();
            let redirect = url::Url::parse(url)
                .unwrap()
                .query_pairs()
                .find(|(key, _)| key == "redirect_uri")
                .unwrap()
                .1
                .into_owned();
            assert_eq!(redirect, format!("{}/v1/oauth_callback/custom_mock", base));
            let (code, state) = authorize(&provider, url).await;
            let path = redirect.strip_prefix(base).unwrap();
            let callback = browser
                .get(&format!("{path}?code={code}&state={state}"), &[])
                .await;
            assert_eq!(callback.status, StatusCode::FOUND, "{}", callback.text());
            common::assert_auth_cookie(&callback.headers, "__client", base, false);
            common::assert_binding_cookie(&callback.headers, base, true);
            assert!(callback.headers["location"]
                .to_str()
                .unwrap()
                .contains("__orbit_status=complete"));
            assert_eq!(
                provider.server.token_requests().last().unwrap().form["redirect_uri"],
                redirect
            );
            let client = browser.get("/v1/client", &[]).await.value();
            assert_eq!(client["response"]["sessions"].as_array().unwrap().len(), 1);
            let deleted = browser.delete("/v1/client", None, &headers).await;
            common::assert_auth_cookie(&deleted.headers, "__client", base, true);
        }
    }
}

#[tokio::test]
async fn https_proxy_enables_secure_auth_cookies_and_allows_only_its_configured_origin() {
    use axum::{http::HeaderMap, middleware};
    let h = harness_with(EnvOverrides {
        base_url: Some("http://localhost:4000".into()),
        ..common::proxied()
    })
    .await;
    let state = h.state();
    let client = orbitid_core::testing::TestClient::new(common::build(state.clone()).layer(
        middleware::from_fn_with_state(state.clone(), orbitid_core::http::cors),
    ));
    let origin = "https://app.example.com";
    let response = client.get("/v1/client", &[("origin", origin)]).await;
    assert_eq!(response.headers["access-control-allow-origin"], origin);
    assert!(response.headers["set-cookie"]
        .to_str()
        .unwrap()
        .contains("; Secure"));
    let other = client
        .get("/v1/client", &[("origin", "https://other.example.com")])
        .await;
    assert!(!other.headers.contains_key("access-control-allow-origin"));
    let mut headers = HeaderMap::new();
    let binding = orbitid_federation::oauth_browser_cookie(
        state,
        &headers,
        "nonce",
        orbitid_core::http::AuthBase::Public,
    );
    assert!(binding.contains("; Secure; SameSite=None"));
    orbitid_identity::trusted_devices::set_trusted_device_cookie(
        &mut headers,
        state,
        "device",
        orbitid_core::http::now() + 60_000,
    );
    assert!(headers["set-cookie"].to_str().unwrap().contains("; Secure"));
}
