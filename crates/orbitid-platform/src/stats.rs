//! Aggregate instance statistics for the dashboard overview (`GET /v1/stats`),
//! ported from the retired TypeScript server.

use orbitid_core::error::Result;
use orbitid_core::state::AppState;
use serde::{Deserialize, Serialize};

const DAY_MS: i64 = 86_400_000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DailyCount {
    pub date: String,
    pub count: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProviderCount {
    pub provider: String,
    pub count: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InstanceStatsJson {
    pub users_total: i64,
    pub users_active_7d: i64,
    pub sessions_active: i64,
    pub organizations_total: i64,
    pub signups_by_day: Vec<DailyCount>,
    pub signins_by_day: Vec<DailyCount>,
    pub banned_users: i64,
    pub locked_users: i64,
    pub mfa_enabled_users: i64,
    pub top_social_providers: Vec<ProviderCount>,
}

/// Civil date from a day number since the Unix epoch (Howard Hinnant's algorithm),
/// so the crate needs no date/time dependency for a UTC `YYYY-MM-DD`.
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let day_of_era = z - era * 146_097;
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let mut year = year_of_era + era * 400;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_prime = (5 * day_of_year + 2) / 153;
    let day = (day_of_year - (153 * month_prime + 2) / 5 + 1) as u32;
    let month = if month_prime < 10 {
        month_prime + 3
    } else {
        month_prime - 9
    } as u32;
    if month <= 2 {
        year += 1;
    }
    (year, month, day)
}

fn utc_date(timestamp_ms: i64) -> String {
    let days = timestamp_ms.div_euclid(DAY_MS);
    let (year, month, day) = civil_from_days(days);
    format!("{year:04}-{month:02}-{day:02}")
}

/// Shared SQL for the overview and user list. Both use the alias `u`.
pub const HAS_MFA: &str = "(u.totp_verified OR EXISTS (SELECT 1 FROM phone_numbers p \
    WHERE p.user_id = u.id AND p.reserved_for_second_factor AND p.verified))";

pub fn locked_at(time_slot: &str) -> String {
    format!("(u.locked AND (u.lockout_expires_at IS NULL OR u.lockout_expires_at > {time_slot}))")
}

const DAYS: i64 = 30;

fn day_window(now: i64) -> (i64, i64) {
    let end = (now.div_euclid(DAY_MS) + 1) * DAY_MS;
    (end - DAYS * DAY_MS, end)
}

fn zero_fill(rows: Vec<(i64, i64)>, start: i64) -> Vec<DailyCount> {
    let mut days: Vec<_> = (0..DAYS)
        .map(|day| DailyCount {
            date: utc_date(start + day * DAY_MS),
            count: 0,
        })
        .collect();
    for (index, count) in rows {
        days[index as usize].count = count;
    }
    days
}

async fn by_day(state: &AppState, table: &'static str, now: i64) -> Result<Vec<DailyCount>> {
    let (start, end) = day_window(now);
    let sql = format!(
        "SELECT (created_at - $1::bigint) / {DAY_MS}, count(*) FROM {table} \
        WHERE created_at >= $1 AND created_at < $2 GROUP BY 1"
    );
    let rows = sqlx::query_as(&sql)
        .bind(start)
        .bind(end)
        .fetch_all(&state.pool)
        .await?;
    Ok(zero_fill(rows, start))
}

/// Snapshot of the instance's aggregate counts.
pub async fn instance_stats(state: &AppState) -> Result<InstanceStatsJson> {
    let now = orbitid_core::http::now();
    let sql = format!(
        "SELECT count(*), count(*) FILTER (WHERE u.last_active_at >= $1), \
         count(*) FILTER (WHERE u.banned), count(*) FILTER (WHERE {}), \
         count(*) FILTER (WHERE {HAS_MFA}), \
         (SELECT count(*) FROM sessions WHERE status = 'active' AND expire_at > $2), \
         (SELECT count(*) FROM organizations) FROM users u",
        locked_at("$2")
    );
    let (
        users_total,
        users_active_7d,
        banned_users,
        locked_users,
        mfa_enabled_users,
        sessions_active,
        organizations_total,
    ) = sqlx::query_as(&sql)
        .bind(now - 7 * DAY_MS)
        .bind(now)
        .fetch_one(&state.pool)
        .await?;
    let providers: Vec<(String, i64)> = sqlx::query_as(
        "SELECT provider, count(*) FROM external_accounts \
         GROUP BY provider ORDER BY count(*) DESC, provider ASC LIMIT 10",
    )
    .fetch_all(&state.pool)
    .await?;

    Ok(InstanceStatsJson {
        users_total,
        users_active_7d,
        sessions_active,
        organizations_total,
        signups_by_day: by_day(state, "users", now).await?,
        signins_by_day: by_day(state, "sessions", now).await?,
        banned_users,
        locked_users,
        mfa_enabled_users,
        top_social_providers: providers
            .into_iter()
            .map(|(provider, count)| ProviderCount { provider, count })
            .collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn utc_dates_match_javascript() {
        assert_eq!(utc_date(0), "1970-01-01");
        assert_eq!(utc_date(86_400_000), "1970-01-02");
        // 2024-02-29T23:59:59Z
        assert_eq!(utc_date(1_709_251_199_000), "2024-02-29");
    }

    #[tokio::test]
    async fn sql_buckets_include_start_and_exclude_next_midnight() {
        let ctx = orbitid_core::testing::test_state().await;
        let now = 1_709_251_199_000;
        let (start, end) = day_window(now);
        sqlx::query("INSERT INTO users (id, public_metadata, private_metadata, unsafe_metadata, created_at, updated_at)
            SELECT 'user_' || n, '{}', '{}', '{}', t, t FROM unnest($1::bigint[]) WITH ORDINALITY AS points(t,n)")
            .bind(vec![start - 1, start, start + DAY_MS - 1, start + DAY_MS, end - 1, end])
            .execute(&ctx.state.pool).await.unwrap();
        let days = by_day(&ctx.state, "users", now).await.unwrap();
        assert_eq!(days, zero_fill(vec![(0, 2), (1, 1), (29, 1)], start));
    }

    #[test]
    fn series_is_thirty_days_oldest_first() {
        let (start, end) = day_window(1_709_251_199_000);
        assert_eq!(utc_date(end), "2024-03-01");
        assert_eq!(day_window(end - 1), (start, end));
        assert_eq!(day_window(end).0, start + DAY_MS);
        let days = zero_fill(vec![(29, 2), (0, 1)], start);
        assert_eq!(days[0].count, 1);
        assert_eq!(days[1].count, 0);
        assert_eq!(days[29].count, 2);
        assert_eq!(days.len(), 30);
        assert_eq!(days[29].date, "2024-02-29");
        assert_eq!(days[0].date, "2024-01-31");
    }
}
