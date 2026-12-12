mod common;

use common::setup;
use orbitid_identity::org_lists::OrgList;
use orbitid_identity::org_shared::{require_organization, ListParams};
use serde_json::json;

#[tokio::test]
async fn overview_and_filters_agree_for_phone_mfa_and_expired_locks() {
    let h = setup().await;
    let pool = &h.state().pool;
    sqlx::query("INSERT INTO users (id,public_metadata,private_metadata,unsafe_metadata,created_at,updated_at,locked,lockout_expires_at)
        VALUES ('user_phone','{}','{}','{}',1,1,true,1), ('user_locked','{}','{}','{}',1,1,true,null)")
        .execute(pool).await.unwrap();
    sqlx::query("INSERT INTO phone_numbers (id,user_id,phone,verified,reserved_for_second_factor,created_at,updated_at)
        VALUES ('phone','user_phone','+15555550100',true,true,1,1),('other','user_locked','+15555550101',false,true,1,1)")
        .execute(pool).await.unwrap();
    sqlx::query(
        "INSERT INTO email_addresses (id,user_id,email,created_at,updated_at)
        VALUES ('em','user_phone','person@example.com',1,1)",
    )
    .execute(pool)
    .await
    .unwrap();
    let stats = h.get("/v1/stats").await.value();
    assert_eq!(stats["mfa_enabled_users"], 1);
    assert_eq!(stats["locked_users"], 1);
    for (query, id) in [
        ("email_address=PERSON%40EXAMPLE.COM", "user_phone"),
        ("phone_number=%2B15555550101", "user_locked"),
        ("mfa=true", "user_phone"),
        ("locked=false", "user_phone"),
        ("mfa=false", "user_locked"),
        ("locked=true", "user_locked"),
    ] {
        let result = h
            .get(&format!("/v1/users?paginated=true&{query}"))
            .await
            .value();
        assert_eq!(result["total_count"], 1, "{result}");
        let user = &result["data"][0];
        assert_eq!(user["id"], id);
        assert_eq!(user["two_factor_enabled"], id == "user_phone");
        assert_eq!(user["locked"], id == "user_locked");
        assert_eq!(
            h.get(&format!("/v1/users/count?{query}")).await.value()["total_count"],
            1
        );
    }
}

#[tokio::test]
async fn recent_lists_are_bounded_and_keep_the_same_tie_break_as_paginated_lists() {
    let h = setup().await;
    let pool = &h.state().pool;
    sqlx::query("INSERT INTO users (id,public_metadata,private_metadata,unsafe_metadata,created_at,updated_at)
        SELECT 'user_'||i,'{}','{}','{}',1,1 FROM generate_series(1,6) i")
        .execute(pool).await.unwrap();
    sqlx::query("INSERT INTO email_addresses (id,user_id,email,created_at,updated_at)
        VALUES ('old','user_6','old@example.com',1,1), ('primary','user_6','first@example.com',2,2),
                ('new','user_5','later@example.com',2,2), ('early','user_5','early@example.com',1,1)")
        .execute(pool).await.unwrap();
    sqlx::query("UPDATE users SET primary_email_address_id='primary' WHERE id='user_6'")
        .execute(pool)
        .await
        .unwrap();
    for sort in ["updated_at", "last_sign_in_at", "last_active_at", "id"] {
        let page = h
            .get(&format!(
                "/v1/users?order_by=-{sort}&limit=1&offset=1&paginated=true"
            ))
            .await
            .value();
        assert_eq!(page["data"][0]["id"], "user_5", "{sort}");
        assert_eq!(
            page["data"][0]["email_addresses"][0]["email_address"],
            "early@example.com"
        );
    }
    let detail = h.get("/v1/users/user_5").await.value();
    assert_eq!(
        detail["email_addresses"][0]["email_address"],
        "early@example.com"
    );
    let fixture = h.create_session("user_6").await;
    sqlx::query("INSERT INTO sessions (id,client_id,user_id,status,last_active_at,expire_at,abandon_at,created_at,updated_at)
        SELECT 'zz_'||i,$1,'user_6','active',1,2,3,1,1 FROM generate_series(10,30) i")
        .bind(&fixture.client_id).execute(pool).await.unwrap();
    sqlx::query("UPDATE sessions SET created_at=1, actor='{}', auth_method='oauth'")
        .execute(pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO sign_ins (id, client_id, status, state, created_session_id, abandon_at, created_at, updated_at)
        VALUES ('si_old', $1, 'complete', '{}', 'zz_30', 1, 1, 1),
               ('si_new', $1, 'complete', $2, 'zz_30', 1, 2, 2)")
        .bind(&fixture.client_id).bind(json!({"second": {"strategy": "trusted_device"}}))
        .execute(pool).await.unwrap();
    for (table, limit, first) in [("users", 5, "user_6"), ("sessions", 20, "zz_30")] {
        let recent = h.get(&format!("/v1/stats/recent_{table}")).await.value();
        assert_eq!(recent["data"].as_array().unwrap().len(), limit);
        assert!(recent.get("total_count").is_none());
        let row = &recent["data"][0];
        assert_eq!(row["id"], first);
        assert!(row.get("user").is_none() && row.get("private_metadata").is_none());
        if table == "sessions" {
            assert_eq!(row["public_user_data"]["user_id"], "user_6");
            assert_eq!(row["public_user_data"]["identifier"], "first@example.com");
            assert_eq!(row["second_factor_skipped_by_trusted_device"], true);
            assert_eq!(
                recent["data"][1]["second_factor_skipped_by_trusted_device"],
                false
            );
            assert_eq!(row["impersonated"], true);
            assert_eq!(row["sign_in_method"], "oauth");
        } else {
            assert_eq!(recent["data"][1]["email"], "early@example.com");
            assert_eq!(row["label"], "first@example.com");
            assert_eq!(row["email"], "first@example.com");
        }
        for offset in 0..2 {
            let page = h
                .get(&format!(
                    "/v1/{table}?limit=1&offset={offset}&paginated=true"
                ))
                .await
                .value();
            assert_eq!(page["data"][0]["id"], recent["data"][offset]["id"]);
            assert_eq!(
                page["total_count"],
                if table == "sessions" { 22 } else { 6 }
            );
        }
    }
}

#[tokio::test]
async fn organization_pages_filter_before_paging_and_preserve_surface_fields() {
    let h = setup().await;
    let state = h.state();
    sqlx::query(
        "INSERT INTO organizations (id,name,public_metadata,private_metadata,created_at,updated_at)
        VALUES ('org_x','Sample','{}','{}',1,1)",
    )
    .execute(&state.pool)
    .await
    .unwrap();
    sqlx::query("INSERT INTO organization_invitations
        (id,organization_id,email,role_key,token_hash,public_metadata,private_metadata,expires_at,created_at,updated_at)
        SELECT 'inv_'||i,'org_x','a_'||i||'@example.com','org:member','hash_'||i,'{}','{\"note\":true}',
        CASE WHEN i=1 THEN 1 ELSE NULL END,1,1 FROM generate_series(1,3) i")
        .execute(&state.pool).await.unwrap();
    let org = require_organization(state, "org_x").await.unwrap();
    let list = OrgList {
        page: ListParams {
            paginated: true,
            limit: 1,
            offset: 1,
        },
        search: Some("a_"),
        order_by: Some("email_address"),
        backend: false,
    };
    let (rows, total) = list
        .invitations(state, &org, Some("pending"))
        .await
        .unwrap();
    assert_eq!(total, 2);
    assert_eq!(rows[0].id, "inv_3");
    assert!(rows[0].private_metadata.is_none());
    assert_eq!(rows[0].organization_name.as_deref(), Some("Sample"));
    let path = "/v1/organizations/org_x/invitations";
    let page = h
        .get(&format!(
            "{path}?limit=1&offset=1&order_by=email_address&status=pending&query=a_"
        ))
        .await
        .value();
    assert_eq!(page["total_count"], 2);
    assert_eq!(page["data"][0]["id"], "inv_3");
    assert_eq!(page["data"][0]["private_metadata"], json!({"note":true}));
    let fallback = h
        .get(&format!("{path}?order_by=unknown&limit=1"))
        .await
        .value();
    assert_eq!(fallback["data"][0]["id"], "inv_3");
    let expired = h.get(&format!("{path}?status=expired")).await.value();
    assert_eq!(expired["total_count"], 1);
    assert_eq!(expired["data"][0]["status"], "expired");
    let empty = h.get(&format!("{path}?offset=10")).await.value();
    assert_eq!(empty["data"], json!([]));
    assert_eq!(empty["total_count"], 3);

    sqlx::query("INSERT INTO users (id,username,username_lower,first_name,public_metadata,private_metadata,unsafe_metadata,created_at,updated_at)
        SELECT 'user_'||i,'person'||i,'person'||i,'Ana','{}','{}','{}',1,1 FROM generate_series(1,3) i")
        .execute(&state.pool).await.unwrap();
    sqlx::query("INSERT INTO organization_memberships
        (id,organization_id,user_id,role_key,public_metadata,private_metadata,created_at,updated_at)
        SELECT 'member_'||i,'org_x','user_'||i,'org:member','{}','{}',1,1 FROM generate_series(1,2) i")
        .execute(&state.pool).await.unwrap();
    sqlx::query("INSERT INTO roles (id,key,name,created_at,updated_at)
        VALUES ('role_member','org:member','Contributor',1,1) ON CONFLICT (key) DO UPDATE SET name = EXCLUDED.name")
        .execute(&state.pool).await.unwrap();
    for query in ["org%3Amember", "CONTRIBUTOR", "unmatched"] {
        let page = h
            .get(&format!(
                "/v1/organizations/org_x/memberships?query={query}"
            ))
            .await
            .value();
        assert_eq!(
            page["total_count"],
            if query == "unmatched" { 0 } else { 2 },
            "{page}"
        );
    }
    let page = h
        .get("/v1/organizations/org_x/memberships?query=ANA&role=org:member&limit=1&offset=1")
        .await
        .value();
    assert_eq!(page["total_count"], 2, "{page}");
    assert_eq!(page["data"][0]["id"], "member_1");
    let client_members = OrgList {
        page: ListParams {
            paginated: false,
            limit: 1,
            offset: 1,
        },
        search: Some("person"),
        order_by: Some("created_at"),
        backend: false,
    };
    let (members, total) = client_members
        .memberships(state, &org, Some("org:member"), &[])
        .await
        .unwrap();
    assert_eq!(total, 2);
    assert_eq!(members.len(), 2);
    assert_eq!(members[0].id, "member_1");
    assert!(members.iter().all(|item| item.private_metadata.is_none()));
    for (role, expected) in [("CONTRIBUTOR", 2), ("Viewer", 0)] {
        let (_, total) = client_members
            .memberships(state, &org, Some(role), &[])
            .await
            .unwrap();
        assert_eq!(total, expected);
    }
    let filtered = h.get("/v1/users?organization_id=org_x&username=PERSON2,person3&user_id=user_1,user_2,user_3&paginated=true").await.value();
    assert_eq!(filtered["total_count"], 1);
    assert_eq!(filtered["data"][0]["id"], "user_2");
}
