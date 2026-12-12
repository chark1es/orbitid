//! Organization lists share filtering, stable paging and batched serialization
//! across HTTP surfaces. Only the backend includes private metadata.
use orbitid_core::http::now;
use orbitid_core::models::{OrganizationInvitationRow, OrganizationMembershipRow, OrganizationRow};
use orbitid_core::resources::{OrganizationInvitationJson, OrganizationMembershipJson};
use orbitid_core::{AppState, Result};
use sqlx::{postgres::PgRow, FromRow, Postgres, QueryBuilder};

use crate::org_serializers::serialize_invitation_page;
use crate::org_shared::ListParams;
use crate::serializers::serialize_memberships;

pub struct OrgList<'a> {
    pub page: ListParams,
    pub search: Option<&'a str>,
    pub order_by: Option<&'a str>,
    pub backend: bool,
}

impl OrgList<'_> {
    async fn fetch<'a, T>(
        &self,
        state: &AppState,
        extra_sort: (&str, &str),
        filter: impl Fn(&mut QueryBuilder<'a, Postgres>),
    ) -> Result<(Vec<T>, i64)>
    where
        T: for<'r> FromRow<'r, PgRow> + Send + Unpin,
    {
        let mut select = QueryBuilder::new("SELECT item.* ");
        filter(&mut select);
        let order = self.order_by.unwrap_or("-created_at");
        let field = order.trim_start_matches(['+', '-']);
        let (column, descending) = match field {
            "created_at" => ("created_at", order.starts_with('-')),
            "updated_at" => ("updated_at", order.starts_with('-')),
            value if value == extra_sort.0 => (extra_sort.1, order.starts_with('-')),
            _ => ("created_at", true),
        };
        let dir = if descending { " DESC" } else { " ASC" };
        select.push(" ORDER BY item.").push(column).push(dir);
        select.push(", item.id").push(dir);
        if self.page.paginated {
            select
                .push(" LIMIT ")
                .push_bind(self.page.limit)
                .push(" OFFSET ")
                .push_bind(self.page.offset);
        }
        let rows = select.build_query_as().fetch_all(&state.pool).await?;
        let len = rows.len() as i64;
        let total = if !self.page.paginated {
            len
        } else if len < self.page.limit && (len > 0 || self.page.offset == 0) {
            self.page.offset + len
        } else {
            let mut count = QueryBuilder::new("SELECT count(*) ");
            filter(&mut count);
            count.build_query_scalar().fetch_one(&state.pool).await?
        };
        Ok((rows, total))
    }

    pub async fn invitations(
        &self,
        state: &AppState,
        org: &OrganizationRow,
        status: Option<&str>,
    ) -> Result<(Vec<OrganizationInvitationJson>, i64)> {
        let at = now();
        let (rows, total) = self
            .fetch::<OrganizationInvitationRow>(state, ("email_address", "email"), |sql| {
                sql.push("FROM organization_invitations item WHERE item.organization_id = ")
                    .push_bind(&org.id);
                if let Some(status) = status {
                    sql.push(" AND (CASE WHEN item.status = 'pending' AND item.expires_at <= ")
                        .push_bind(at)
                        .push(" THEN 'expired' ELSE item.status END) = ")
                        .push_bind(status);
                }
                if let Some(query) = self.search {
                    sql.push(" AND strpos(item.email, ")
                        .push_bind(query)
                        .push(") > 0");
                }
            })
            .await?;
        let items = serialize_invitation_page(state, &rows, Some(org), self.backend, at).await?;
        Ok((items, total))
    }

    pub async fn memberships(
        &self,
        state: &AppState,
        org: &OrganizationRow,
        role: Option<&str>,
        user_ids: &[String],
    ) -> Result<(Vec<OrganizationMembershipJson>, i64)> {
        let (rows, total) = self
            .fetch::<OrganizationMembershipRow>(state, ("role", "role_key"), |sql| {
                sql.push("FROM organization_memberships item ");
                if self.search.is_some() {
                    sql.push("JOIN users u ON u.id = item.user_id ");
                }
                if (self.backend && self.search.is_some()) || (!self.backend && role.is_some()) {
                    sql.push("LEFT JOIN roles r ON r.key = item.role_key ");
                }
                sql.push("WHERE item.organization_id = ").push_bind(&org.id);
                if !user_ids.is_empty() {
                    sql.push(" AND item.user_id = ANY(")
                        .push_bind(user_ids)
                        .push(")");
                }
                if let Some(role) = role {
                    sql.push(" AND (item.role_key = ").push_bind(role);
                    if !self.backend {
                        sql.push(" OR lower(r.name) = lower(")
                            .push_bind(role)
                            .push(")");
                    }
                    sql.push(")");
                }
                if let Some(search) = self.search {
                    // Match the displayed identifier (primary email, then fallback
                    // email, then username), not every secondary address.
                    sql.push(" AND (");
                    let identifier = format!(
                        "coalesce({}, u.username)",
                        crate::serializers::PRIMARY_EMAIL
                    );
                    let mut fields = vec!["u.id", "u.first_name", "u.last_name"];
                    if self.backend {
                        fields.extend(["item.role_key", "r.name"]);
                    }
                    // Give direct matches a chance to skip the email lookup.
                    fields.push(&identifier);
                    for (i, field) in fields.iter().enumerate() {
                        if i > 0 {
                            sql.push(" OR ");
                        }
                        sql.push("strpos(lower(")
                            .push(field)
                            .push("), lower(")
                            .push_bind(search)
                            .push(")) > 0");
                    }
                    sql.push(")");
                }
            })
            .await?;
        Ok((
            serialize_memberships(state, &rows, self.backend).await?,
            total,
        ))
    }
}
