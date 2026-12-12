//! Small projections for the two Overview lists. Keep the limits inside the
//! subqueries so only the visible rows need identifiers and sign-in details.
use orbitid_core::models::SessionRow;
use orbitid_core::{AppState, Result};
use orbitid_platform::default_avatar;
use serde_json::{json, Value};

use super::session::{activity, parse_auth_method, parse_session_status};
use super::user::PRIMARY_EMAIL;

#[derive(sqlx::FromRow)]
struct RecentUser {
    id: String,
    label: String,
    email: Option<String>,
    image_url: Option<String>,
    created_at: i64,
}

pub async fn recent_users(state: &AppState) -> Result<Vec<Value>> {
    let rows: Vec<RecentUser> = sqlx::query_as(&format!(
        "SELECT id, created_at, image_url, email, \
         coalesce(nullif(concat_ws(' ', nullif(first_name,''), nullif(last_name,'')), ''), \
                  nullif(username,''), email, id) AS label \
         FROM (SELECT u.id, u.first_name, u.last_name, u.username, u.created_at, u.image_url, \
                      {PRIMARY_EMAIL} AS email FROM users u \
               ORDER BY u.created_at DESC, u.id DESC LIMIT 5) recent \
         ORDER BY created_at DESC, id DESC"
    ))
    .fetch_all(&state.pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|row| {
            json!({
                "id": row.id, "label": row.label, "email": row.email,
                "image_url": row.image_url.unwrap_or_else(|| default_avatar(&row.label)),
                "created_at": row.created_at,
            })
        })
        .collect())
}

#[derive(sqlx::FromRow)]
struct RecentSession {
    #[sqlx(flatten)]
    session: SessionRow,
    first_name: Option<String>,
    last_name: Option<String>,
    identifier: String,
    trusted_skip: bool,
}

pub async fn recent_sessions(state: &AppState) -> Result<Vec<Value>> {
    let rows: Vec<RecentSession> = sqlx::query_as(&format!(
        "SELECT s.*, u.first_name, u.last_name, coalesce({PRIMARY_EMAIL}, u.username, '') AS identifier, \
         coalesce((SELECT si.state #>> '{{second,strategy}}' = 'trusted_device' FROM sign_ins si \
                   WHERE si.created_session_id = s.id ORDER BY si.created_at DESC, si.id DESC LIMIT 1), false) AS trusted_skip \
         FROM (SELECT * FROM sessions ORDER BY created_at DESC, id DESC LIMIT 20) s \
         JOIN users u ON u.id = s.user_id ORDER BY s.created_at DESC, s.id DESC"
    )).fetch_all(&state.pool).await?;
    Ok(rows
        .into_iter()
        .map(|row| {
            let s = row.session;
            json!({
                "id": s.id, "created_at": s.created_at, "status": parse_session_status(&s.status),
                "sign_in_method": s.auth_method.as_deref().and_then(parse_auth_method),
                "impersonated": s.actor.as_ref().is_some_and(|actor| !actor.0.is_null()),
                "second_factor_skipped_by_trusted_device": row.trusted_skip,
                "public_user_data": { "user_id": s.user_id, "first_name": row.first_name,
                    "last_name": row.last_name, "identifier": row.identifier },
                "latest_activity": activity(&s),
            })
        })
        .collect())
}
