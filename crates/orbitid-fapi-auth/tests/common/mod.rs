//! Test harness: the fapi-auth router wrapped in the same middleware order the
//! server applies, on top of the identity test fixtures.

#![allow(dead_code)]

use axum::middleware;
use axum::Router;
use orbitid_core::config::EnvOverrides;
use orbitid_core::http::{csrf_protection, error_logging, security_headers, upload_size_limit};
use orbitid_core::testing::TestClient;
use orbitid_core::AppState;
use orbitid_identity::testing::{test_app_state_with, TestApp};

pub fn build(state: AppState) -> Router {
    orbitid_fapi_auth::router()
        .with_state(state.clone())
        .layer(middleware::from_fn_with_state(
            state.clone(),
            csrf_protection,
        ))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            upload_size_limit,
        ))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            security_headers,
        ))
        .layer(middleware::from_fn(error_logging))
}

pub struct Harness {
    pub app: TestApp,
    pub client: TestClient,
}

impl Harness {
    pub fn state(&self) -> &AppState {
        self.app.state()
    }

    /// A second browser with its own cookie jar, against the same state.
    pub fn other_browser(&self) -> TestClient {
        TestClient::new(build(self.app.state().clone()))
    }
}

pub async fn harness() -> Harness {
    harness_with(EnvOverrides::default()).await
}

pub async fn harness_with(overrides: EnvOverrides) -> Harness {
    let app = test_app_state_with(overrides).await;
    let client = TestClient::new(build(app.state().clone()));
    Harness { app, client }
}

/// Sends a `application/x-www-form-urlencoded` POST through the same router
/// (the `OrbitJson` extractor accepts forms as well as JSON).
pub async fn raw_form(
    state: &AppState,
    path: &str,
    cookie: Option<&str>,
    form: &[(&str, &str)],
) -> orbitid_core::testing::TestResponse {
    use tower::ServiceExt;
    let mut serializer = url::form_urlencoded::Serializer::new(String::new());
    for (key, value) in form {
        serializer.append_pair(key, value);
    }
    let mut builder = axum::http::Request::builder()
        .method("POST")
        .uri(path)
        .header("content-type", "application/x-www-form-urlencoded");
    if let Some(cookie) = cookie {
        builder = builder.header("cookie", cookie);
    }
    let request = builder
        .body(axum::body::Body::from(serializer.finish()))
        .expect("request");
    let response = build(state.clone()).oneshot(request).await.expect("router");
    let status = response.status();
    let headers = response.headers().clone();
    let body = axum::body::to_bytes(response.into_body(), 1024 * 1024)
        .await
        .expect("body");
    orbitid_core::testing::TestResponse {
        status,
        headers,
        body,
    }
}

/// Sign in with a password and return the completed sign-in resource.
pub async fn password_sign_in(
    harness: &Harness,
    identifier: &str,
    password: &str,
) -> serde_json::Value {
    let response = harness
        .client
        .post(
            "/v1/client/sign_ins",
            Some(serde_json::json!({ "identifier": identifier, "password": password })),
            &[],
        )
        .await;
    assert_eq!(response.status, 200, "{}", response.text());
    response.value()["response"].clone()
}

/// Creates a verified password user through the identity fixtures.
pub async fn seed_user(
    harness: &Harness,
    email: &str,
    password: &str,
) -> orbitid_identity::testing::TestUser {
    orbitid_identity::testing::create_test_user(harness.state(), email, password)
        .await
        .expect("create user")
}

pub const HTTP_CANONICAL: &str = "http://auth.dev.test:4000";
pub const HTTPS_PROXY: &str = "https://app.dev.test/__orbit";
pub const CANONICAL: &str = "https://auth.example.com";
pub const SAME_ORIGIN_PROXY: &str = "https://auth.example.com/__orbit";
pub const PROXY: &str = "https://app.example.com/__orbit";

pub fn proxied() -> EnvOverrides {
    EnvOverrides {
        base_url: Some(CANONICAL.into()),
        proxy_url: Some(PROXY.into()),
        ..Default::default()
    }
}

pub fn browser_headers(base: &str) -> Vec<(&'static str, &str)> {
    let mut headers = vec![("origin", base.trim_end_matches("/__orbit"))];
    if base == SAME_ORIGIN_PROXY {
        headers.push(("x-orbitid-proxy", "1"));
    }
    headers
}

pub fn assert_binding_cookie(headers: &axum::http::HeaderMap, base: &str, cleared: bool) {
    assert_auth_cookie(headers, "__orbit_oauth", base, cleared);
}

// TestClient records cookies by name only, so check the browser-visible scope separately.
pub fn assert_auth_cookie(headers: &axum::http::HeaderMap, name: &str, base: &str, cleared: bool) {
    let prefix = format!("{name}=");
    let cookie = headers
        .get_all("set-cookie")
        .iter()
        .map(|line| line.to_str().unwrap())
        .find(|line| line.starts_with(&prefix))
        .unwrap_or_else(|| panic!("missing {name}"));
    let binding = name == "__orbit_oauth";
    let expected = if !binding {
        "Path=/"
    } else if base.ends_with("/__orbit") {
        "Path=/__orbit/v1"
    } else {
        "Path=/v1"
    };
    assert_eq!(
        cookie.split("; ").find(|part| part.starts_with("Path=")),
        Some(expected),
        "{cookie}"
    );
    assert!(!cookie.to_lowercase().contains("domain="), "{cookie}");
    assert_eq!(
        cookie.starts_with(&format!("{prefix}; Max-Age=0;")),
        cleared
    );
    let secure = base.starts_with("https://");
    assert_eq!(cookie.contains("; Secure"), secure, "{cookie}");
    if !cleared {
        let same_site = if binding && secure {
            "SameSite=None"
        } else {
            "SameSite=Lax"
        };
        assert!(cookie.contains(same_site), "{cookie}");
    }
}

pub async fn invite(h: &Harness, invited: &str) -> String {
    let owner = seed_user(h, "owner@acme.test", "Sup3r-secret!").await;
    let org = orbitid_identity::testing::create_test_organization(
        h.state(),
        "Acme",
        Some("acme"),
        &owner.user.id,
    )
    .await
    .unwrap();
    let (_, ticket) = orbitid_identity::orgs::create_organization_invitation(
        h.state(),
        &org,
        &orbitid_identity::orgs::CreateInvitationInput {
            email: invited.into(),
            role_key: None,
            inviter_user_id: Some(owner.user.id.clone()),
            redirect_url: Some(format!("{:x<1990}", "http://localhost:3000/stored/")),
            public_metadata: None,
            private_metadata: None,
            expires_at: None,
        },
    )
    .await
    .unwrap();
    ticket
}
