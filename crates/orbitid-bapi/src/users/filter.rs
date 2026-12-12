//! User list filters, ported from `modules/admin/users/shared.ts`.

use orbitid_core::db::helpers::contains_pattern;
use orbitid_platform::stats::{locked_at, HAS_MFA};

use crate::shared::{normalize_email, parse_bool_query, Bind, QueryPairs, Where};

/// Applies `query`, array filters, `banned`, `locked`, `is_anonymous`, `mfa`,
/// `last_active_at_since` and date bounds. Array filters are intersected.
pub fn user_where(query: &QueryPairs, now: i64) -> Where {
    let mut filter = Where::new();
    if let Some(search) = query.raw("query").map(str::trim).filter(|q| !q.is_empty()) {
        let slot = filter.bind_text(contains_pattern(search));
        // One `IN (… UNION …)` instead of per-row `EXISTS` probes: each branch is a
        // plain `LIKE '%term%'` the planner can answer from its trigram index
        // (migration 0018), so a search no longer scans every user and email.
        filter.clauses.push(format!(
            "u.id IN (\
             SELECT s.id FROM users s WHERE lower(s.id) LIKE {slot} ESCAPE '\\' \
             OR lower(s.username) LIKE {slot} ESCAPE '\\' \
             OR lower(s.first_name) LIKE {slot} ESCAPE '\\' \
             OR lower(s.last_name) LIKE {slot} ESCAPE '\\' \
             OR lower(coalesce(s.first_name, '') || ' ' || coalesce(s.last_name, '')) LIKE {slot} ESCAPE '\\' \
             UNION SELECT e.user_id FROM email_addresses e WHERE lower(e.email) LIKE {slot} ESCAPE '\\' \
             UNION SELECT p.user_id FROM phone_numbers p WHERE lower(p.phone) LIKE {slot} ESCAPE '\\')"
        ));
    }

    for (param, table, column) in [
        ("email_address", "email_addresses", "email"),
        ("phone_number", "phone_numbers", "phone"),
        (
            "organization_id",
            "organization_memberships",
            "organization_id",
        ),
    ] {
        let mut values = query.values(param);
        if values.is_empty() {
            continue;
        }
        if param == "email_address" {
            values = values.iter().map(|email| normalize_email(email)).collect();
        }
        let slot = filter.push(Bind::TextList(values));
        filter.raw(format!(
            "u.id IN (SELECT user_id FROM {table} WHERE {column} = ANY({slot}))"
        ));
    }
    for (param, column) in [
        ("username", "u.username_lower"),
        ("external_id", "u.external_id"),
        ("user_id", "u.id"),
    ] {
        let mut values = query.values(param);
        if !values.is_empty() {
            if param == "username" {
                values = values.iter().map(|value| value.to_lowercase()).collect();
            }
            filter.one_of_text(column, &values);
        }
    }

    if let Some(banned) = parse_bool_query(query.raw("banned")) {
        filter.equal_bool("u.banned", banned);
    }
    if let Some(locked) = parse_bool_query(query.raw("locked")) {
        let time = filter.push(Bind::Int(now));
        filter.equal_bool(&locked_at(&time), locked);
    }
    if let Some(anonymous) = parse_bool_query(query.raw("is_anonymous")) {
        filter.equal_bool("u.is_anonymous", anonymous);
    }
    if let Some(mfa) = parse_bool_query(query.raw("mfa")) {
        filter.equal_bool(HAS_MFA, mfa);
    }
    if let Some(since) = query.raw("last_active_at_since").and_then(parse_int) {
        filter.at_least("u.last_active_at", since);
    }
    if let Some(after) = query.raw("created_at_after").and_then(parse_int) {
        filter.at_least("u.created_at", after);
    }
    if let Some(before) = query.raw("created_at_before").and_then(parse_int) {
        filter.before("u.created_at", before);
    }
    filter
}

fn parse_int(raw: &str) -> Option<i64> {
    raw.trim().parse::<f64>().ok().map(|value| value as i64)
}

/// Columns accepted by `?order_by` on the users list.
pub const USER_ORDER_COLUMNS: &[(&str, &str)] = &[
    ("created_at", "u.created_at"),
    ("updated_at", "u.updated_at"),
    ("last_sign_in_at", "u.last_sign_in_at"),
    ("last_active_at", "u.last_active_at"),
    ("id", "u.id"),
];
