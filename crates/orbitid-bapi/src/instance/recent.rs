use axum::extract::State;
use axum::Json;
use orbitid_core::{AppState, Result};
use orbitid_identity::serializers::overview::{recent_sessions, recent_users};
use serde_json::{json, Value};

pub(super) async fn users(State(state): State<AppState>) -> Result<Json<Value>> {
    Ok(Json(json!({ "data": recent_users(&state).await? })))
}

pub(super) async fn sessions(State(state): State<AppState>) -> Result<Json<Value>> {
    Ok(Json(json!({ "data": recent_sessions(&state).await? })))
}
