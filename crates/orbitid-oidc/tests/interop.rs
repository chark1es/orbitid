//! Ported from `test/core/oidc-interop-*`, `security/silent-auth` provider parts
//! and `oidc-provider-tokens` (JWT access tokens).

mod common;

use axum::body::Body;
use axum::http::{Method, StatusCode};
use serde_json::json;

use common::{
    authorize, basic, challenge_for, code_flow, decode_claims, harness, insert_user, location,
    pkce_verifier, query_of, send, settings, REDIRECT_URI,
};

#[tokio::test]
async fn form_post_response_mode() {
    let h = harness().await;
    let browser = insert_user(&h, "user@example.com").await;
    let app = h.create_app(json!({})).await;
    let response = send(
        &h.router,
        Method::GET,
        &format!("/oauth/authorize?{}", {
            url::form_urlencoded::Serializer::new(String::new())
                .extend_pairs([
                    ("client_id", app["client_id"].as_str().unwrap()),
                    ("redirect_uri", REDIRECT_URI),
                    ("response_type", "code"),
                    ("scope", "openid"),
                    ("state", "fp"),
                    ("response_mode", "form_post"),
                ])
                .finish()
        }),
        Body::empty(),
        &[("cookie", &browser.cookie)],
    )
    .await;
    assert_eq!(response.status, StatusCode::OK);
    assert_eq!(response.headers["content-type"], "text/html; charset=utf-8");
    let csp = response
        .headers
        .get("content-security-policy")
        .unwrap()
        .to_str()
        .unwrap();
    assert!(csp.contains("form-action http://localhost:3000"));
    let html = response.text();
    assert!(html.contains(&format!("action=\"{REDIRECT_URI}\"")));
    assert!(html.contains("name=\"code\""));
    assert!(html.contains("name=\"state\" value=\"fp\""));
    assert!(!html.contains("<script>document.forms[0].submit()</script>"));
}

#[tokio::test]
async fn prompt_login_and_max_age_do_not_loop() {
    let h = harness().await;
    let browser = insert_user(&h, "user@example.com").await;
    let app = h.create_app(json!({})).await;
    let client_id = app["client_id"].as_str().unwrap();

    let forced = authorize(
        &h,
        &browser,
        &[
            ("client_id", client_id),
            ("redirect_uri", REDIRECT_URI),
            ("response_type", "code"),
            ("scope", "openid"),
            ("prompt", "login"),
            ("max_age", "0"),
        ],
    )
    .await;
    // `authorize` follows a redirect only; a sign-in redirect has no code.
    assert!(!forced.contains_key("code"));

    let response = send(
        &h.router,
        Method::GET,
        &format!("/oauth/authorize?{}", {
            url::form_urlencoded::Serializer::new(String::new())
                .extend_pairs([
                    ("client_id", client_id),
                    ("redirect_uri", REDIRECT_URI),
                    ("response_type", "code"),
                    ("scope", "openid"),
                    ("prompt", "login"),
                    ("max_age", "0"),
                ])
                .finish()
        }),
        Body::empty(),
        &[("cookie", &browser.cookie)],
    )
    .await;
    assert_eq!(response.status, StatusCode::FOUND);
    let target = url::Url::parse(&location(&response)).unwrap();
    assert_eq!(
        format!("{}{}", target.origin().ascii_serialization(), target.path()),
        "http://localhost:3000/sign-in"
    );
    let return_url = url::Url::parse(
        &target
            .query_pairs()
            .find(|(key, _)| key == "redirect_url")
            .unwrap()
            .1,
    )
    .unwrap();
    assert!(return_url.query_pairs().all(|(key, _)| key != "prompt"));
    assert!(return_url.query_pairs().all(|(key, _)| key != "max_age"));
    // The sign-in page is told not to reuse the existing session.
    assert!(target
        .query_pairs()
        .any(|(key, value)| key == "fresh" && value == "1"));

    // A stale first factor cannot satisfy max_age.
    sqlx::query("UPDATE sessions SET first_factor_verified_at = $1 WHERE id = $2")
        .bind(orbitid_core::http::now() - 10 * 60_000)
        .bind(&browser.session_id)
        .execute(&h.state().pool)
        .await
        .unwrap();
    let silent = authorize(
        &h,
        &browser,
        &[
            ("client_id", client_id),
            ("redirect_uri", REDIRECT_URI),
            ("response_type", "code"),
            ("scope", "openid"),
            ("prompt", "none"),
            ("max_age", "60"),
        ],
    )
    .await;
    assert_eq!(silent["error"], "login_required");

    let interactive = send(
        &h.router,
        Method::GET,
        &format!("/oauth/authorize?{}", {
            url::form_urlencoded::Serializer::new(String::new())
                .extend_pairs([
                    ("client_id", client_id),
                    ("redirect_uri", REDIRECT_URI),
                    ("response_type", "code"),
                    ("scope", "openid"),
                    ("max_age", "60"),
                ])
                .finish()
        }),
        Body::empty(),
        &[("cookie", &browser.cookie)],
    )
    .await;
    assert_eq!(interactive.status, StatusCode::FOUND);
    let interactive = url::Url::parse(&location(&interactive)).unwrap();
    assert_eq!(interactive.path(), "/sign-in");
    assert!(interactive
        .query_pairs()
        .any(|(key, value)| key == "fresh" && value == "1"));

    // `select_account` needs a new sign-in too.
    let select = send(
        &h.router,
        Method::GET,
        &format!("/oauth/authorize?{}", {
            url::form_urlencoded::Serializer::new(String::new())
                .extend_pairs([
                    ("client_id", client_id),
                    ("redirect_uri", REDIRECT_URI),
                    ("response_type", "code"),
                    ("scope", "openid"),
                    ("prompt", "select_account"),
                ])
                .finish()
        }),
        Body::empty(),
        &[("cookie", &browser.cookie)],
    )
    .await;
    assert_eq!(select.status, StatusCode::FOUND);
    let select = url::Url::parse(&location(&select)).unwrap();
    assert_eq!(select.path(), "/sign-in");
    assert!(select
        .query_pairs()
        .any(|(key, value)| key == "fresh" && value == "1"));
}

#[tokio::test]
async fn login_hint_for_another_account_is_not_silent_sso() {
    let h = harness().await;
    let browser = insert_user(&h, "user@example.com").await;
    insert_user(&h, "other-hint@example.com").await;
    let app = h.create_app(json!({})).await;
    let client_id = app["client_id"].as_str().unwrap();
    let silent = authorize(
        &h,
        &browser,
        &[
            ("client_id", client_id),
            ("redirect_uri", REDIRECT_URI),
            ("response_type", "code"),
            ("scope", "openid"),
            ("prompt", "none"),
            ("login_hint", "other-hint@example.com"),
        ],
    )
    .await;
    assert_eq!(silent["error"], "login_required");

    // Same account is fine.
    let same = authorize(
        &h,
        &browser,
        &[
            ("client_id", client_id),
            ("redirect_uri", REDIRECT_URI),
            ("response_type", "code"),
            ("scope", "openid"),
            ("prompt", "none"),
            ("login_hint", "user@example.com"),
        ],
    )
    .await;
    assert!(same["code"].starts_with("oac_"));
}

#[tokio::test]
async fn signed_out_and_paused_sign_ins_are_not_marked_fresh() {
    let h = harness().await;
    let app = h.create_app(json!({})).await;
    let client_id = app["client_id"].as_str().unwrap();
    let query = url::form_urlencoded::Serializer::new(String::new())
        .extend_pairs([
            ("client_id", client_id),
            ("redirect_uri", REDIRECT_URI),
            ("response_type", "code"),
            ("scope", "openid"),
        ])
        .finish();
    let response = send(
        &h.router,
        Method::GET,
        &format!("/oauth/authorize?{query}"),
        Body::empty(),
        &[],
    )
    .await;
    assert_eq!(response.status, StatusCode::FOUND);
    let target = url::Url::parse(&location(&response)).unwrap();
    assert_eq!(target.path(), "/sign-in");
    assert!(target.query_pairs().all(|(key, _)| key != "fresh"));

    // A browser holding a session paused at MFA enrolment, as a social sign-in leaves it when it returns here: no
    // code from the unfinished session, and no `fresh`, so the sign-in page lets it finish instead of ending it.
    let paused = insert_user(&h, "paused@example.com").await;
    sqlx::query("UPDATE sessions SET status = 'pending' WHERE id = $1")
        .bind(&paused.session_id)
        .execute(&h.state().pool)
        .await
        .unwrap();
    let response = send(
        &h.router,
        Method::GET,
        &format!("/oauth/authorize?{query}"),
        Body::empty(),
        &[("cookie", &paused.cookie)],
    )
    .await;
    assert_eq!(response.status, StatusCode::FOUND);
    let target = url::Url::parse(&location(&response)).unwrap();
    assert_eq!(target.path(), "/sign-in");
    assert!(target
        .query_pairs()
        .all(|(key, _)| key != "fresh" && key != "code"));
}

#[tokio::test]
async fn login_hint_for_another_account_does_not_loop_after_sign_in() {
    let h = harness().await;
    let browser = insert_user(&h, "user@example.com").await;
    let hinted = insert_user(&h, "other-hint@example.com").await;
    let app = h.create_app(json!({})).await;
    let client_id = app["client_id"].as_str().unwrap();
    let query = url::form_urlencoded::Serializer::new(String::new())
        .extend_pairs([
            ("client_id", client_id),
            ("redirect_uri", REDIRECT_URI),
            ("response_type", "code"),
            ("scope", "openid"),
            ("login_hint", "other-hint@example.com"),
        ])
        .finish();
    let response = send(
        &h.router,
        Method::GET,
        &format!("/oauth/authorize?{query}"),
        Body::empty(),
        &[("cookie", &browser.cookie)],
    )
    .await;
    assert_eq!(response.status, StatusCode::FOUND);
    let target = url::Url::parse(&location(&response)).unwrap();
    assert_eq!(target.path(), "/sign-in");
    assert!(target
        .query_pairs()
        .any(|(key, value)| key == "fresh" && value == "1"));
    // The sign-in page still gets the hint to prefill.
    assert!(target
        .query_pairs()
        .any(|(key, value)| key == "login_hint" && value == "other-hint@example.com"));
    let return_url = url::Url::parse(
        &target
            .query_pairs()
            .find(|(key, _)| key == "redirect_url")
            .unwrap()
            .1,
    )
    .unwrap();
    assert!(return_url.query_pairs().all(|(key, _)| key != "login_hint"));

    // Whoever signs in, the hinted account or the one that was already there, resuming the request finishes it
    // instead of asking again.
    for cookie in [&hinted.cookie, &browser.cookie] {
        let resumed = send(
            &h.router,
            Method::GET,
            &format!("{}?{}", return_url.path(), return_url.query().unwrap()),
            Body::empty(),
            &[("cookie", cookie)],
        )
        .await;
        assert_eq!(resumed.status, StatusCode::FOUND);
        let callback = url::Url::parse(&location(&resumed)).unwrap();
        assert!(callback.as_str().starts_with(REDIRECT_URI));
        assert!(callback
            .query_pairs()
            .any(|(key, value)| key == "code" && value.starts_with("oac_")));
    }
}

#[tokio::test]
async fn loopback_ports_are_tolerated_but_host_and_path_are_not() {
    let h = harness().await;
    let browser = insert_user(&h, "user@example.com").await;
    let web = h
        .create_app(json!({"redirect_uris":["http://127.0.0.1/callback"]}))
        .await;
    let changed = h
        .client
        .get(
            &format!(
                "/oauth/authorize?client_id={}&redirect_uri=http://127.0.0.1:53121/callback&response_type=code",
                web["client_id"].as_str().unwrap()
            ),
            &[("cookie", &browser.cookie)],
        )
        .await;
    assert_eq!(changed.status, StatusCode::BAD_REQUEST);
    let app = h
        .create_app(json!({
            "name": "Native",
            "application_type": "native",
            "redirect_uris": ["http://127.0.0.1/callback"],
            "pkce_required": true,
        }))
        .await;
    let verifier = pkce_verifier();
    let ok = authorize(
        &h,
        &browser,
        &[
            ("client_id", app["client_id"].as_str().unwrap()),
            ("redirect_uri", "http://127.0.0.1:53121/callback"),
            ("response_type", "code"),
            ("scope", "openid"),
            ("code_challenge", &challenge_for(&verifier)),
            ("code_challenge_method", "S256"),
        ],
    )
    .await;
    assert!(ok["code"].starts_with("oac_"));

    for redirect in [
        "http://localhost:53121/callback",
        "http://127.0.0.1:53121/other",
    ] {
        let rejected = h
            .client
            .get(
                &format!("/oauth/authorize?{}", {
                    url::form_urlencoded::Serializer::new(String::new())
                        .extend_pairs([
                            ("client_id", app["client_id"].as_str().unwrap()),
                            ("redirect_uri", redirect),
                            ("response_type", "code"),
                            ("scope", "openid"),
                        ])
                        .finish()
                }),
                &[("cookie", &browser.cookie)],
            )
            .await;
        assert_eq!(rejected.status, StatusCode::BAD_REQUEST, "{redirect}");
    }
}

#[tokio::test]
async fn rfc6749_form_encoded_and_raw_basic_credentials_both_work() {
    let h = harness().await;
    let browser = insert_user(&h, "user@example.com").await;
    let app = h.create_app(json!({})).await;
    let client_id = app["client_id"].as_str().unwrap();
    let secret = "s3cret with space:and-colon";
    sqlx::query("UPDATE oauth_applications SET client_secret_hash = $2 WHERE id = $1")
        .bind(app["id"].as_str().unwrap())
        .bind(orbitid_core::crypto::sha256(secret))
        .execute(&h.state().pool)
        .await
        .unwrap();

    // Raw Basic (the common mistake) and RFC 6749 form-encoded Basic.
    for encoded in [false, true] {
        let query = authorize(
            &h,
            &browser,
            &[
                ("client_id", client_id),
                ("redirect_uri", REDIRECT_URI),
                ("response_type", "code"),
                ("scope", "openid"),
            ],
        )
        .await;
        let key = if encoded {
            "s3cret%20with%20space%3Aand-colon"
        } else {
            secret
        };
        let response = h
            .form_with_auth(
                "/oauth/token",
                &[
                    ("grant_type", "authorization_code"),
                    ("code", query["code"].as_str()),
                    ("redirect_uri", REDIRECT_URI),
                ],
                &basic(client_id, key),
            )
            .await;
        assert_eq!(response.status, StatusCode::OK, "{}", response.text());
    }
}

#[tokio::test]
async fn jwt_access_tokens_are_signed_recorded_and_revocable() {
    let h = harness().await;
    settings(
        &h,
        json!({ "oidcProvider": { "accessTokenFormat": "jwt" } }),
    )
    .await;
    let browser = insert_user(&h, "user@example.com").await;
    let app = h.create_app(json!({})).await;
    let flow = code_flow(&h, &browser, &app, "openid email offline_access").await;
    let access = flow.tokens["access_token"].as_str().unwrap();
    assert!(!access.starts_with("oat_"));
    let invalid_hint = browser
        .client
        .get(&format!("/oauth/end_session?id_token_hint={access}"), &[])
        .await;
    assert_eq!(invalid_hint.status, StatusCode::BAD_REQUEST);

    let claims = decode_claims(access);
    assert_eq!(claims["iss"], common::BASE_URL);
    assert_eq!(claims["sub"], browser.user.id);
    assert_eq!(claims["aud"], app["client_id"]);
    assert_eq!(claims["azp"], app["client_id"]);
    assert_eq!(claims["scope"], "openid email offline_access");
    assert_eq!(claims["sid"], browser.session_id);
    assert!(claims["iat"].is_number());
    assert!(claims["exp"].is_number());
    assert!(claims["jti"].is_string());

    let info = h
        .client
        .get(
            "/oauth/userinfo",
            &[("authorization", &format!("Bearer {access}"))],
        )
        .await;
    assert_eq!(info.status, StatusCode::OK);
    assert_eq!(info.value()["email"], "user@example.com");

    h.form_with_auth(
        "/oauth/revoke",
        &[("token", access)],
        &basic(
            app["client_id"].as_str().unwrap(),
            app["client_secret"].as_str().unwrap(),
        ),
    )
    .await;
    let after = h
        .client
        .get(
            "/oauth/userinfo",
            &[("authorization", &format!("Bearer {access}"))],
        )
        .await;
    assert_eq!(after.status, StatusCode::UNAUTHORIZED);
    let introspected = h
        .form_with_auth(
            "/oauth/introspect",
            &[("token", access)],
            &basic(
                app["client_id"].as_str().unwrap(),
                app["client_secret"].as_str().unwrap(),
            ),
        )
        .await;
    assert_eq!(introspected.value(), json!({ "active": false }));

    // Discovery advertises the JWT format.
    let doc = h
        .client
        .get("/.well-known/openid-configuration", &[])
        .await
        .value();
    assert_eq!(doc["access_token_format"], "jwt");

    // A grant row whose token is a forged/garbage JWS is rejected.
    let now = orbitid_core::http::now();
    let forged = "aaa.bbb.ccc";
    sqlx::query(
        "INSERT INTO oauth_grants (id, kind, application_id, user_id, token_hash, scopes, \
         session_id, revoked, expires_at, created_at) VALUES ($1,'access',$2,$3,$4,'openid',$5,false,$6,$7)",
    )
    .bind(orbitid_core::ids::new_id(orbitid_core::ids::id_prefix::OAUTH_GRANT))
    .bind(app["id"].as_str().unwrap())
    .bind(&browser.user.id)
    .bind(orbitid_core::crypto::sha256(forged))
    .bind(&browser.session_id)
    .bind(now + 600_000)
    .bind(now)
    .execute(&h.state().pool)
    .await
    .unwrap();
    let rejected = h
        .client
        .get(
            "/oauth/userinfo",
            &[("authorization", &format!("Bearer {forged}"))],
        )
        .await;
    assert_eq!(rejected.status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn jwt_access_token_refresh_preserves_the_session_binding() {
    let h = harness().await;
    settings(
        &h,
        json!({ "oidcProvider": { "accessTokenFormat": "jwt" } }),
    )
    .await;
    let browser = insert_user(&h, "user@example.com").await;
    let app = h.create_app(json!({})).await;
    let flow = code_flow(&h, &browser, &app, "openid email offline_access").await;
    let refreshed = h
        .form(
            "/oauth/token",
            &[
                ("grant_type", "refresh_token"),
                (
                    "refresh_token",
                    flow.tokens["refresh_token"].as_str().unwrap(),
                ),
                ("client_id", app["client_id"].as_str().unwrap()),
                ("client_secret", app["client_secret"].as_str().unwrap()),
            ],
        )
        .await;
    assert_eq!(refreshed.status, StatusCode::OK);
    let claims = decode_claims(refreshed.value()["access_token"].as_str().unwrap());
    assert_eq!(claims["sid"], browser.session_id);
}

#[tokio::test]
async fn concurrent_refreshes_do_not_destroy_the_grant() {
    let h = harness().await;
    common::settings(
        &h,
        serde_json::json!({"oidcProvider":{"refreshTokenReuseGraceSeconds":30}}),
    )
    .await;
    let browser = insert_user(&h, "user@example.com").await;
    let app = h.create_app(json!({})).await;
    let flow = code_flow(&h, &browser, &app, "openid email offline_access").await;
    let refresh = flow.tokens["refresh_token"].as_str().unwrap().to_string();
    let client_id = app["client_id"].as_str().unwrap().to_string();
    let secret = app["client_secret"].as_str().unwrap().to_string();

    let request = |token: String, client_id: String, secret: String| {
        let path = "/oauth/token".to_string();
        let router = h.router.clone();
        async move {
            send(
                &router,
                Method::POST,
                &path,
                Body::from(
                    url::form_urlencoded::Serializer::new(String::new())
                        .extend_pairs([
                            ("grant_type", "refresh_token"),
                            ("refresh_token", token.as_str()),
                            ("client_id", client_id.as_str()),
                            ("client_secret", secret.as_str()),
                        ])
                        .finish(),
                ),
                &[("content-type", "application/x-www-form-urlencoded")],
            )
            .await
        }
    };
    let (a, b) = tokio::join!(
        request(refresh.clone(), client_id.clone(), secret.clone()),
        request(refresh, client_id, secret)
    );
    let winner = if a.status == StatusCode::OK {
        a.value()
    } else {
        assert_eq!(b.status, StatusCode::OK, "{}", b.text());
        b.value()
    };
    let survivor = h
        .form(
            "/oauth/token",
            &[
                ("grant_type", "refresh_token"),
                ("refresh_token", winner["refresh_token"].as_str().unwrap()),
                ("client_id", app["client_id"].as_str().unwrap()),
                ("client_secret", app["client_secret"].as_str().unwrap()),
            ],
        )
        .await;
    assert_eq!(survivor.status, StatusCode::OK);
}

#[tokio::test]
async fn authorization_post_and_errors_preserve_state_and_issuer() {
    let h = harness().await;
    let browser = insert_user(&h, "post@example.com").await;
    let app = h.create_app(json!({})).await;
    let base = [
        ("client_id", app["client_id"].as_str().unwrap()),
        ("redirect_uri", REDIRECT_URI),
        ("response_type", "code"),
        ("state", "posted"),
    ];
    for (name, expected) in [
        ("scope", None),
        ("request", Some("request_not_supported")),
        ("request_uri", Some("request_uri_not_supported")),
        ("code_challenge", Some("invalid_request")),
        ("code_challenge_method", Some("invalid_request")),
    ] {
        let body = url::form_urlencoded::Serializer::new(String::new())
            .extend_pairs(base)
            .append_pair(name, "openid")
            .finish();
        let response = send(
            &h.router,
            Method::POST,
            "/oauth/authorize",
            Body::from(body),
            &[
                ("content-type", "application/x-www-form-urlencoded"),
                ("cookie", &browser.cookie),
            ],
        )
        .await;
        assert_eq!(response.status, StatusCode::FOUND, "{}", response.text());
        let result = common::query_of(&location(&response));
        assert_eq!(result["state"], "posted");
        assert_eq!(result["iss"], common::BASE_URL);
        assert_eq!(result.get("error").map(String::as_str), expected);
        assert_eq!(result.contains_key("code"), expected.is_none());
    }
    let duplicate = h
        .form(
            "/oauth/authorize",
            &[("client_id", "one"), ("client_id", "two")],
        )
        .await;
    assert_eq!(duplicate.value()["error"], "invalid_request");
}

#[tokio::test]
async fn code_exchange_requires_matching_redirect_pkce_and_one_auth_method() {
    let h = harness().await;
    let browser = insert_user(&h, "code@example.com").await;
    let app = h.create_app(json!({})).await;
    let id = app["client_id"].as_str().unwrap();
    let secret = app["client_secret"].as_str().unwrap();
    let response = authorize(
        &h,
        &browser,
        &[
            ("client_id", id),
            ("redirect_uri", REDIRECT_URI),
            ("response_type", "code"),
        ],
    )
    .await;
    let auth = basic(id, secret).replacen("Basic", "basic", 1);
    let mut params = vec![
        ("grant_type", "authorization_code"),
        ("code", response["code"].as_str()),
    ];
    let missing = h.form_with_auth("/oauth/token", &params, &auth).await;
    assert_eq!(missing.value()["error"], "invalid_request");
    params.push(("redirect_uri", REDIRECT_URI));
    let verifier = pkce_verifier();
    for (name, value, error) in [
        ("code_verifier", verifier.as_str(), "invalid_grant"),
        ("client_secret", secret, "invalid_request"),
        ("client_id", "different", "invalid_request"),
        ("code", "duplicate", "invalid_request"),
    ] {
        let mut invalid = params.clone();
        invalid.push((name, value));
        let result = h.form_with_auth("/oauth/token", &invalid, &auth).await;
        assert_eq!(result.value()["error"], error, "{name}");
    }
    let success = h.form_with_auth("/oauth/token", &params, &auth).await;
    assert_eq!(success.status, StatusCode::OK, "{}", success.text());
    assert_eq!(success.headers["cache-control"], "no-store");
    assert_eq!(success.headers["pragma"], "no-cache");
    let malformed = h.form("/oauth/token", &[("client_id", id)]).await;
    assert_eq!(malformed.status, StatusCode::BAD_REQUEST);
    assert_eq!(malformed.value()["error"], "invalid_request");
    let revoke = h
        .form_with_auth(
            "/oauth/revoke",
            &[("token", "unknown"), ("token_type_hint", "extension")],
            &auth,
        )
        .await;
    assert_eq!(revoke.status, StatusCode::OK);
}

#[tokio::test]
async fn consent_enforces_public_client_pkce_before_issuance() {
    let h = harness().await;
    let browser = insert_user(&h, "consent@example.com").await;
    let app = h.create_app(json!({"public":true})).await;
    for (challenge, method) in [
        (None, None),
        (Some("abc"), Some("plain")),
        (Some("abc"), Some("S256")),
    ] {
        let response = send(
            &h.router,
            Method::POST,
            "/oauth/consent",
            Body::from(
                json!({"client_id":app["client_id"], "redirect_uri":REDIRECT_URI,
                "approve":true, "code_challenge":challenge, "code_challenge_method":method})
                .to_string(),
            ),
            &[
                ("content-type", "application/json"),
                ("cookie", &browser.cookie),
            ],
        )
        .await;
        assert_eq!(response.value()["error"], "invalid_request");
    }
}

#[tokio::test]
async fn consent_form_post_keeps_the_code_out_of_the_url() {
    let h = harness().await;
    let browser = insert_user(&h, "form@example.com").await;
    let app = h.create_app(json!({"consent_screen_enabled":true})).await;
    for approve in [true, false] {
        let response = send(
            &h.router,
            Method::POST,
            "/oauth/consent",
            Body::from(
                json!({"client_id":app["client_id"], "redirect_uri":REDIRECT_URI,
                "approve":approve, "response_mode":"form_post", "state":"s1"})
                .to_string(),
            ),
            &[
                ("content-type", "application/json"),
                ("cookie", &browser.cookie),
            ],
        )
        .await;
        let body = response.value();
        assert!(body.get("redirect_url").is_none());
        assert_eq!(body["form_post"]["action"], REDIRECT_URI);
        let fields = &body["form_post"]["fields"];
        assert_eq!(fields["iss"], common::BASE_URL);
        assert_eq!(fields["state"], "s1");
        assert_eq!(fields["code"].is_string(), approve);
        assert_eq!(fields["error"].is_string(), !approve);
    }
}

#[tokio::test]
async fn hosted_consent_form_action_is_only_the_registered_web_origin() {
    use orbitid_oidc::routes::consent::form_post_origin;
    let h = harness().await;
    let app = h.create_app(json!({})).await;
    let id = app["client_id"].as_str().unwrap();
    for (mode, callback, expected) in [
        ("form_post", REDIRECT_URI, Some("http://localhost:3000")),
        ("form_post", "https://other.example/cb", None),
        ("query", REDIRECT_URI, None),
    ] {
        let request = format!(
            "https://issuer.example/oauth/authorize?client_id={id}&response_mode={mode}&redirect_uri={callback}"
        );
        let page = url::form_urlencoded::Serializer::new(String::new())
            .append_pair("client_id", id)
            .append_pair("redirect_url", &request)
            .finish();
        let actual = form_post_origin(h.state(), Some(&page)).await;
        assert_eq!(actual.as_deref(), expected);
    }
}

#[tokio::test]
async fn unsupported_response_modes_are_rejected_before_issuing_codes() {
    let h = harness().await;
    let browser = insert_user(&h, "mode@example.com").await;
    let app = h
        .create_app(
            json!({"application_type":"native","redirect_uris":["com.example.app:/callback"]}),
        )
        .await;
    let id = app["client_id"].as_str().unwrap();
    for mode in ["fragment", "form_post"] {
        let request = format!(
            "/oauth/authorize?response_type=code&client_id={id}&redirect_uri=com.example.app:/callback&response_mode={mode}"
        );
        let result = browser.client.get(&request, &[]).await;
        assert_eq!(result.value()["error"], "unsupported_response_mode");
        let result = browser
            .client
            .post(
                "/oauth/consent",
                Some(
                    json!({"client_id":id, "redirect_uri":"com.example.app:/callback",
                "response_mode":mode, "approve":true}),
                ),
                &[],
            )
            .await;
        assert_eq!(result.value()["error"], "unsupported_response_mode");
    }
}

#[tokio::test]
async fn userinfo_requires_one_token_transport() {
    let h = harness().await;
    let mixed = h
        .form_with_auth(
            "/oauth/userinfo",
            &[("access_token", "body")],
            "Bearer header",
        )
        .await;
    assert_eq!(mixed.status, StatusCode::BAD_REQUEST);
    assert_eq!(mixed.value()["error"], "invalid_request");
    let duplicate = h
        .form(
            "/oauth/userinfo",
            &[("access_token", "a"), ("access_token", "b")],
        )
        .await;
    assert_eq!(duplicate.status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn oauth_budgets_are_scoped_to_endpoint_and_registered_client() {
    let h = harness().await;
    settings(&h, json!({"security":{"rateLimitEnabled":true}})).await;
    let app = h.create_app(json!({})).await;
    let other = h.create_app(json!({})).await;
    let path = |client: &serde_json::Value| {
        format!(
            "/oauth/authorize?client_id={}",
            client["client_id"].as_str().unwrap()
        )
    };
    assert_eq!(
        h.client.get(&path(&app), &[]).await.status,
        StatusCode::BAD_REQUEST
    );
    let key = format!("oauth:authorize:client:{}", app["id"].as_str().unwrap());
    sqlx::query("UPDATE rate_limit_windows SET count=1200 WHERE key=$1")
        .bind(&key)
        .execute(&h.state().pool)
        .await
        .unwrap();
    let blocked = h.client.get(&path(&app), &[]).await;
    assert_eq!(blocked.status, StatusCode::TOO_MANY_REQUESTS);
    assert!(blocked.headers.contains_key("retry-after"));
    assert_eq!(
        h.client.get(&path(&other), &[]).await.status,
        StatusCode::BAD_REQUEST
    );
    let params = [("grant_type", "unknown")];
    assert_eq!(
        h.form("/oauth/token", &params).await.status,
        StatusCode::UNAUTHORIZED
    );
    // Many confidential-client refreshes can share a single egress address.
    let browser = insert_user(&h, "shared-egress@example.com").await;
    let flow = code_flow(&h, &browser, &other, "openid offline_access").await;
    let auth = basic(
        other["client_id"].as_str().unwrap(),
        other["client_secret"].as_str().unwrap(),
    );
    let refresh = flow.tokens["refresh_token"].as_str().unwrap();
    sqlx::query("UPDATE rate_limit_windows SET count=599 WHERE key LIKE 'oauth:token:ip:%'")
        .execute(&h.state().pool)
        .await
        .unwrap();
    let rotate = |token| [("grant_type", "refresh_token"), ("refresh_token", token)];
    let accepted = h
        .form_with_auth("/oauth/token", &rotate(refresh), &auth)
        .await;
    assert_eq!(accepted.status, StatusCode::OK);
    let successor = accepted.value();
    let next = successor["refresh_token"].as_str().unwrap();
    let limited = h.form_with_auth("/oauth/token", &rotate(next), &auth).await;
    assert_eq!(limited.status, StatusCode::TOO_MANY_REQUESTS);
    assert!(limited.headers.contains_key("retry-after"));
    assert_ne!(
        h.form("/oauth/revoke", &[("token", "a")]).await.status,
        StatusCode::TOO_MANY_REQUESTS
    );
}

#[tokio::test]
async fn new_registrations_require_s256_and_native_redirects_are_explicit() {
    let h = harness().await;
    let create = |kind: &str, redirect: &str| json!({"name":"Registered","application_type":kind,"redirect_uris":[redirect]});
    for body in [
        create("web", "com.example.app:/callback"),
        create("native", "myapp://callback"),
        create("native", "myapp:/callback"),
        create("other", "https://example.test"),
    ] {
        assert_eq!(
            h.post("/v1/oauth_applications", body).await.status,
            StatusCode::UNPROCESSABLE_ENTITY
        );
    }
    let native = h
        .post(
            "/v1/oauth_applications",
            create("native", "com.example.app:/callback"),
        )
        .await
        .value();
    assert_eq!(native["pkce_required"], true);
    assert_eq!(native["application_type"], "native");
    let web = h
        .post(
            "/v1/oauth_applications",
            json!({"name":"Web","redirect_uris":["http://127.0.0.1/callback"]}),
        )
        .await
        .value();
    assert_eq!(web["pkce_required"], true);
    assert_eq!(web["application_type"], "web");
    let base = format!(
        "/oauth/authorize?client_id={}&response_type=code&redirect_uri=",
        web["client_id"].as_str().unwrap()
    );
    let bad = h
        .client
        .get(&format!("{base}http://127.0.0.1:49152/callback"), &[])
        .await;
    assert_eq!(bad.status, StatusCode::BAD_REQUEST);
    assert!(!bad.headers.contains_key("location"));
    let missing = h
        .client
        .get(&format!("{base}http://127.0.0.1/callback"), &[])
        .await;
    assert_eq!(query_of(&location(&missing))["error"], "invalid_request");
}

#[tokio::test]
async fn userinfo_requires_openid_except_during_legacy_migration() {
    let h = harness().await;
    let browser = insert_user(&h, "scope@example.com").await;
    let app = h.create_app(json!({})).await;
    let flow = code_flow(&h, &browser, &app, "profile").await;
    let auth = format!("Bearer {}", flow.tokens["access_token"].as_str().unwrap());
    let denied = h
        .client
        .get("/oauth/userinfo", &[("authorization", &auth)])
        .await;
    assert_eq!(denied.status, StatusCode::FORBIDDEN);
    assert_eq!(denied.value()["error"], "insufficient_scope");
    assert!(denied.headers["www-authenticate"]
        .to_str()
        .unwrap()
        .contains("openid"));
    let id = app["id"].as_str().unwrap();
    sqlx::query("UPDATE oauth_applications SET userinfo_requires_openid=false WHERE id=$1")
        .bind(id)
        .execute(&h.state().pool)
        .await
        .unwrap();
    assert_eq!(
        h.client
            .get("/oauth/userinfo", &[("authorization", &auth)])
            .await
            .status,
        StatusCode::OK
    );
    let path = format!("/v1/oauth_applications/{id}");
    assert!(h
        .patch(&path, json!({"userinfo_requires_openid":true}))
        .await
        .status
        .is_success());
    assert_eq!(
        h.client
            .get("/oauth/userinfo", &[("authorization", &auth)])
            .await
            .status,
        StatusCode::FORBIDDEN
    );
}

#[tokio::test]
async fn stored_consent_does_not_silently_grant_offline_access() {
    let h = harness().await;
    let browser = insert_user(&h, "offline@example.com").await;
    let app = h.create_app(json!({"consent_screen_enabled":true})).await;
    sqlx::query("INSERT INTO oauth_consents(application_id,user_id,scopes,created_at) VALUES($1,$2,'openid offline_access',0)")
        .bind(app["id"].as_str().unwrap()).bind(&browser.user.id).execute(&h.state().pool).await.unwrap();
    for scope in ["openid", "openid offline_access"] {
        let result = authorize(
            &h,
            &browser,
            &[
                ("client_id", app["client_id"].as_str().unwrap()),
                ("redirect_uri", REDIRECT_URI),
                ("response_type", "code"),
                ("scope", scope),
                ("prompt", "none"),
            ],
        )
        .await;
        if scope == "openid" {
            assert!(result.contains_key("code"));
        } else {
            assert_eq!(result["error"], "consent_required");
            assert!(!result.contains_key("code"));
        }
    }
}

#[tokio::test]
async fn all_jwks_routes_expose_only_the_same_public_fields() {
    let h = harness().await;
    let kid = orbitid_credentials::rotate_signing_key(h.state())
        .await
        .unwrap();
    sqlx::query("UPDATE signing_keys SET public_jwk=public_jwk || '{\"d\":\"private\",\"extra\":true}'::jsonb")
        .execute(&h.state().pool).await.unwrap();
    let keys = orbitid_credentials::get_jwks(h.state()).await.unwrap();
    assert_eq!(keys.len(), 2);
    assert!(keys.iter().any(|key| key["kid"] == kid));
    for key in &keys {
        assert_eq!(key["alg"], "RS256");
        assert!(key
            .as_object()
            .unwrap()
            .keys()
            .all(|field| matches!(field.as_str(), "e" | "n" | "kty" | "kid" | "alg" | "use")));
    }
    for path in ["/.well-known/jwks.json", "/v1/jwks", "/oauth/jwks"] {
        let response = h.client.get(path, &[]).await;
        assert_eq!(response.status, StatusCode::OK, "{path}");
        assert_eq!(response.value()["keys"], json!(keys));
    }
}

#[tokio::test]
async fn key_withdrawal_invalidates_only_signed_access_tokens_at_introspection() {
    let h = harness().await;
    let browser = insert_user(&h, "user@example.com").await;
    let app = h.create_app(json!({})).await;
    let auth = basic(
        app["client_id"].as_str().unwrap(),
        app["client_secret"].as_str().unwrap(),
    );
    let opaque = code_flow(&h, &browser, &app, "openid").await;
    let access = opaque.tokens["access_token"].as_str().unwrap();
    assert!(access.starts_with("oat_"));
    settings(
        &h,
        json!({ "oidcProvider": { "accessTokenFormat": "jwt" } }),
    )
    .await;
    let signed = code_flow(&h, &browser, &app, "openid offline_access").await;
    let jwt = signed.tokens["access_token"].as_str().unwrap();
    let refresh = signed.tokens["refresh_token"].as_str().unwrap();
    let kid = orbitid_credentials::get_active_signing_key(h.state())
        .await
        .unwrap()
        .row
        .kid
        .clone();
    for withdrawn in [false, true] {
        if withdrawn {
            orbitid_credentials::keys::revoke_signing_key(h.state(), &kid)
                .await
                .unwrap();
        }
        for (token, active) in [(jwt, !withdrawn), (access, true), (refresh, true)] {
            let response = h
                .form_with_auth("/oauth/introspect", &[("token", token)], &auth)
                .await;
            assert_eq!(response.value()["active"], active);
        }
    }
    let info = h
        .client
        .get(
            "/oauth/userinfo",
            &[("authorization", &format!("Bearer {jwt}"))],
        )
        .await;
    assert_eq!(info.status, StatusCode::UNAUTHORIZED);
}
