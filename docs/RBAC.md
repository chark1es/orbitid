# Roles and permissions

The **key prefix** determines whether a role belongs to a membership or a user. For membership roles,
`organization_id` determines where the role can be assigned.

| Scope | Key prefix | Assigned to | Stored on | Claims |
| --- | --- | --- | --- | --- |
| Organization | `org:` | an organization membership | `organization_memberships.role_key` | `org_role`, `org_permissions` |
| Instance | `app:` | a user (by an operator) | `user_roles` | `roles`, `role_permissions` |

Both are ordinary custom roles created through the Backend API; `org:sys_*` and `app:sys_*` are reserved for seeded
entries, and the two system roles `org:admin` / `org:member` cannot be edited, deleted, or assigned as instance roles.

Which OAuth applications a user may sign in to is a separate rule, not a role or permission: an application owned
by an organization is open to that organization's members and to users an operator granted access to it. See
[APP_ACCESS.md](APP_ACCESS.md).

## Organization role availability

In **Roles & permissions**, set **Role scope** to **Organization**. Filter by an organization to see its
local and shared roles. When creating or editing a role, choose one organization under **Available in**
or select **All organizations**. Shared roles carry that badge in the role list and assignment menus.
Every organization has access to the built-in Admin and Member roles. Sharing a role definition does
not assign it to anyone.

- `POST /v1/roles` accepts an `organization_id` for an `org:` role. A null or omitted ID makes it shared.
  Role keys remain unique across the instance. The backend SDK accepts `organizationId`.
- `PATCH /v1/roles/{id}` preserves availability when the field is omitted. Set it to an organization ID
  to restrict the role or to `null` to share it. Move any memberships and pending invitations in other
  organizations to another role first. Only shared roles can be creator eligible or used as organization defaults.
- `GET /v1/organizations/{id}/roles` and `GET /v1/client/organizations/{id}/roles` return only roles
  available in that organization. The operator catalog at `GET /v1/roles` includes all definitions.
- Deleting an organization removes its local roles and leaves shared roles intact. Webhook consumers
  should remove those local roles on `organization.deleted`. The cascade sends no separate `role.deleted` events.

## Seeded organization permissions

| Permission | `org:admin` | `org:member` | Allows |
|---|---|---|---|
| `org:sys_profile:manage` | yes | no | update the organization name, slug, logo and metadata; organization API keys |
| `org:sys_profile:delete` | yes | no | delete the organization |
| `org:sys_memberships:read` | yes | yes | view members, invitations, requests and roles |
| `org:sys_memberships:manage` | yes | no | add, remove and re-role members; manage invitations and requests. An invitation lets a newcomer create an account even when sign-up is restricted, waitlisted or allowlisted, until it is revoked or expires; switching organizations off does not withdraw it |
| `org:sys_domains:read` | yes | yes | view organization domains |
| `org:sys_domains:manage` | yes | no | add, verify, update and remove domains |
| `org:sys_billing:manage` | yes | no | open the organization's Billing page and its billing portal (`GET /v1/client/organizations/{id}/billing`) |

`org:sys_billing:manage` is new in this release. It is added on the next boot, together with its grant on
`org:admin`. Custom roles do not get it automatically: to let a non-admin handle billing, attach it to a role, for
example `{ "key": "org:billing", "name": "Billing", "permissions": ["org:sys_billing:manage"] }`. See
[ACCOUNT_PAGES.md](ACCOUNT_PAGES.md).

## Creating roles and permissions

```http
POST /v1/roles
{ "key": "org:billing", "name": "Billing", "organization_id": "org_acme", "permissions": ["org:sys_memberships:read"] }

POST /v1/roles
{ "key": "app:support", "name": "Support" }

POST /v1/permissions
{ "key": "app:reports:read", "name": "Read reports" }

POST /v1/roles/{id}/permissions
{ "permissions": ["app:reports:read"] }
```

A permission attached to a role must live in the same namespace as the role: attaching `app:reports:read` to
`org:billing` answers `422 form_param_value_invalid`. `GET /v1/roles` and `GET /v1/permissions` report `scope` on
every object.

`is_creator_eligible` and the `organizations.creatorRole` / `organizations.defaultRole` settings apply only to
shared organization roles.

## Assigning roles

Organization roles are assigned through a membership or an invitation (`POST /v1/organizations/{id}/memberships`
with `role`, `PATCH …/memberships/{userId}`, `POST …/invitations`). An `app:` key is refused with `422`, because it
would leak an instance-scoped key into `org_role` and grant nothing.

To invite a new user to an organization, enable email addresses on the instance. When email addresses are
disabled, both APIs return `422` unless the invited address belongs to an existing account.

Instance roles are assigned only by an operator:

```http
GET /v1/users/{id}/roles
{ "object": "user_roles", "user_id": "user_…", "roles": ["app:support"], "role_permissions": ["app:reports:read"],
  "source": "assigned", "default_role": "app:member" }

PUT /v1/users/{id}/roles
{ "roles": ["app:support"] }        # replaces the whole set; [] means "no instance roles"

DELETE /v1/users/{id}/roles         # drops the assignment: the user inherits the default role again
```

Rules that make this safe:

- The routes live on the Backend API (secret key or same-origin dashboard session). The Frontend API has no route that
  writes `user_roles`.
- Nothing a signed-in user can write reaches these rows: not `PATCH /v1/client/me`, not metadata, not the request body
  of any client call.
- Only `app:` keys that exist are accepted, including the seeded `app:sys_owner` / `app:sys_admin` console grants;
  anything else (an `org:` key, a missing role) is a `422` and leaves the existing assignment untouched.
- `PUT` replaces the whole set, system grants included: `PUT { "roles": [] }` also removes console access. `DELETE`
  (reset) never does; see below. Any `PUT`, even one naming only a system grant, records an explicit assignment, so
  `PUT { "roles": ["app:sys_admin"] }` leaves the user with no custom roles and the default no longer applies. To add
  console access while keeping the default, include the default role in the set, or use `orbitid owner` for Owner.
- A change does not end the user's sessions. The next minted token carries the new roles; a token already issued keeps
  its claims until it expires. `POST /v1/sessions/{id}/revoke` ends a session when you need the change at once. A
  change that removes the user's console access (`app:sys_owner` / `app:sys_admin`) ends their console sessions.

Offline JWT verification cannot discover a database change: a previously issued token remains valid until its
`exp` (60 seconds by default). Applications needing immediate revocation must check session status online in
addition to verifying the signature and expiry. Changing a role's permission set affects future token mints; it
does not rewrite tokens already issued.

## Default instance role

An operator can choose one instance role that every user holds unless they are assigned roles explicitly. It is the
instance setting `roles.defaultRole` (`null` by default, which is also what an upgraded install starts with, so nothing
changes until you pick one):

```http
PATCH /v1/instance
{ "roles": { "defaultRole": "app:member" } }    # or null for no default
```

A user's **effective** instance roles are their system grants (`app:sys_owner`, `app:sys_admin`, which open the
console) plus custom roles from exactly one source, reported as `source` by `GET /v1/users/{id}/roles`:

| Source | When | Custom roles |
| --- | --- | --- |
| `assigned` | The user has custom (non-`app:sys_*`) `user_roles` rows, or an operator set their roles with `PUT` (even to `[]`) | The assigned roles. The default plays no part. |
| `default` | No custom roles were assigned, or the assignment was dropped with `DELETE /v1/users/{id}/roles` | The default role, or none when no default is set |

- **System grants are additive.** They are always part of the effective roles and never decide the source, so an owner
  who follows the default holds `app:sys_owner` *and* the default role. First-run owner setup and `orbitid owner
  <email>` both add the Owner role this way, without pinning the account's custom roles.
- **Reset keeps console access.** `DELETE /v1/users/{id}/roles` removes only custom rows and the explicit marker, so
  resetting the only owner never leaves the console unclaimed.

- **Explicit assignments always win.** Assigning roles replaces the default rather than adding to it. To give a user the
  default *and* another role, assign both.
- **"No roles" is different from "use the default".** `PUT { "roles": [] }` records an explicit empty assignment
  (`users.instance_roles_assigned`), so the user holds nothing even when a default is set. `DELETE` clears that marker
  and the user inherits the default again.
- **Resolved when read, never copied.** The default is not written into `user_roles`. Changing or clearing it applies to
  every inheriting user at their next token mint, and every reader agrees: session tokens, JWT templates (the reserved
  `roles` / `role_permissions` claims), `UserJSON.roles`, `SessionJSON.user`, OIDC `groups` (ID token and userinfo) and
  every SDK `has()` that reads those claims.
- **Guests do not inherit it.** An anonymous (guest) user holds no instance roles unless one is assigned. When the guest
  becomes a full account, the default applies from the next token on. A guest still reports `source: "default"` while
  holding nothing from it. (`GET /v1/users/{id}/roles` answers `404` for an unknown id.)
- **Only custom instance roles.** The default must be an existing `app:` role. `org:` keys are refused because they would
  leak into `roles`, and the seeded `app:sys_owner` / `app:sys_admin` are refused because they open the admin console;
  console access is never inherited. All refusals are `422` with `meta.param_name = "roles.defaultRole"`.
- **The default role cannot be deleted.** `DELETE /v1/roles/{id}` answers `403 not_allowed_access` while the role is
  the default; choose another default (or none) first.
- **A dangling default grants nothing.** The setting can still name a role that no longer exists: a delete racing the
  setting change, a replica that has not seen the new settings yet, or an import. Such a default grants nothing. But
  the setting names a *key*, so re-creating a role with that key grants it again, immediately, to every user who
  follows the default.
- **No marker before this setting.** Before it existed, `PUT { "roles": [] }` did not record an explicit assignment.
  Users cleared that way look like users who were never assigned, so they inherit a default once you set one. The same
  holds for an export taken before this change and imported later. It also covers users whose only rows before the
  upgrade were system grants (for example `PUT { "roles": ["app:sys_admin"] }` meaning "console admin, no app roles"):
  system grants never decide the source, so they inherit the default too. Re-save such users with `PUT` if they must
  keep holding no custom roles.

## Claims and `has()`

The session JWT (and `UserJSON`) carries the instance roles as top-level claims:

```json
{
  "sub": "user_…", "sid": "sess_…",
  "org_id": "org_…", "org_slug": "acme", "org_role": "org:billing",
  "org_permissions": ["org:sys_memberships:read"],
  "roles": ["app:support"],
  "role_permissions": ["app:reports:read"]
}
```

`roles` and `role_permissions` are the user's effective instance roles (the default role included, see above),
recomputed from the database on every mint, so a role change applies at the next token refresh. They are in the reserved-claims list: neither `settings.session.customClaims` nor a JWT template can set
them (a template that tries answers `422`).

Server-side and in the SDKs, `has()` accepts either namespace:

```ts
auth.has({ role: "org:admin" })          // active organization membership
auth.has({ role: "app:support" })        // operator-assigned instance role
auth.has({ permission: "app:reports:read" })
// Node SDK also accepts a feature/permission pair for organization grants:
auth.has({ feature: "reports", permission: "read" })
```

Feature checks never infer instance permissions. React `has()` accepts exactly one check key; use the full
permission key for authorization rather than combining `feature` and `permission`. Browser checks only control
visibility; authorize protected operations on the server using a verified token.

In the Node SDK's `AuthContext` the two are separate fields — `roles` / `rolePermissions` next to `orgRole` /
`orgPermissions` — so an app can tell "this user supports the instance" from "this user is an admin of the active
organization".

## For the dashboard

- Read: `GET /v1/users/{id}/roles` → `{ object: "user_roles", user_id, roles, role_permissions, source, default_role }`.
  `source` is `"assigned"` or `"default"`; `default_role` is the configured instance default (or `null`).
- Write: `PUT /v1/users/{id}/roles` with `{ roles: string[] }`; it returns the same object and the *effective* set
  (a key that no longer exists is dropped). `DELETE /v1/users/{id}/roles` resets the user to the default.
- The role picker should list `GET /v1/roles?limit=100` and filter `scope === "instance"`; organization roles belong in
  the membership editor instead.
- The roles page sets `roles.defaultRole` through `PATCH /v1/instance` and marks the default role in the list.
- `UserJSON.roles` / `UserJSON.role_permissions` are the effective roles on every user object, so a table can show the
  instance roles without a second request. Use `GET /v1/users/{id}/roles` when you need to know where they come from.
- Historical `SessionJSON.actor` is still present (null for every new session); it is display-only and cannot be set.

## Validation and errors

API key syntax: `org:`/`app:` followed by one or more `:`-separated
segments of lowercase letters, digits, `_` or `-` (each starting with a letter or digit). `org:team-lead`,
`app:support_2` and `org:billing:read` are all valid. Keys are compared for equality (or as a `prefix:*` permission
wildcard) and are never parsed into SQL or a route, so a hyphen is only a character.

| Situation | Response |
| --- | --- |
| Key without `org:`/`app:`, uppercase, or with a reserved `sys_` prefix | `422 form_param_format_invalid`, `meta.param_name = "key"` |
| Permission from the other namespace | `422 form_param_value_invalid`, `meta.param_name = "permissions"` (checked **before** any insert/update, so nothing is half-written) |
| `is_creator_eligible` on an `app:` role | `422 form_param_value_invalid`, `meta.param_name = "is_creator_eligible"` |
| Role owned by another organization on a membership or invitation | `422 org_role_not_found`, `meta.param_name = "role"` |
| Instance role on a membership/invitation | `422 form_param_value_invalid`, `meta.param_name = "role"` |
| Instance role that does not exist, or a system role | `422` (`org_role_not_found` / `form_param_value_invalid`) |
| `organizations.creatorRole` / `defaultRole` naming a missing or `app:` role | `422` (`org_role_not_found` / `form_param_format_invalid`), `meta.param_name = "organizations.creatorRole"` |
| `roles.defaultRole` naming an `org:` key or an `app:sys_*` role | `422 form_param_format_invalid`, `meta.param_name = "roles.defaultRole"` |
| `roles.defaultRole` naming a missing role | `422 org_role_not_found`, `meta.param_name = "roles.defaultRole"` |
| Delete a role that is assigned (membership or `user_roles`), the organization creator/default role, or the instance default role | `403 not_allowed_access` |
| Edit or delete a system role/permission | `403 not_allowed_access` |

Organization roles and instance roles are managed by the same endpoints; both keep working while
`organizations.enabled` is false, because instance roles do not depend on the organizations feature.

## Concurrent authorization updates

Replacing a user's instance-role set or a role's permission set is all-or-nothing. Each replacement locks its
stable parent before deleting/inserting grant rows, so concurrent requests produce one complete requested set,
never a merged set. Insert failures roll back the deletion. Individual permission add/remove operations take the
same parent lock. Postgres holds the parent row lock until commit.

Disabling organizations suppresses organization membership/permission claims in newly minted session and OIDC
tokens; instance `app:` grants remain available. Already-issued offline JWTs retain their claims until expiry.
Instance-role assignments have a foreign key to the role key. Deleting a role cascades its assignments, so a
concurrent deletion cannot leave grants that revive when the same key is re-created. Upgrade migrations discard
orphaned assignments before adding that constraint. System-role permissions are read-only through every API.

Organization membership-role changes likewise affect newly minted tokens and live database authorization checks.
Existing third-party JWT consumers can retain the previous `org_role` until token expiry (60 seconds by default).
