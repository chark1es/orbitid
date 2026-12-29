import { queryOptions } from "@tanstack/react-query";
import type {
  AllowlistIdentifierJSON, ApiKeyJSON, BlocklistIdentifierJSON, EnterpriseConnectionJSON,
  InvitationJSON, JwtTemplateJSON, M2MMachineJSON, M2MTokenJSON, OAuthApplicationJSON,
  OrganizationJSON, RoleJSON, SessionJSON, UserJSON, WaitlistEntryJSON, WebhookEndpointJSON,
} from "@orbitid/shared";
import { api, apiAllPages, getApiUrl } from "./api";
import type { RecentSession } from "./activity";
import type { InstanceStatsJSON } from "./types";
import { buildListPath, usersListPath } from "./query";
import type { TableValues } from "./table-search";

// Route loaders start these requests. If one fails before the page mounts, show the error instead of asking again.
const loaded = { retryOnMount: false };

function resource<T>(queryKey: string[], path: string) {
  return queryOptions({ ...loaded, queryKey, queryFn: ({ signal }) => api<T>("GET", path, undefined, signal) });
}

function allPages<T>(queryKey: string[], path: string) {
  return queryOptions({ ...loaded, queryKey, queryFn: ({ signal }) => apiAllPages<T>(path, { signal }) });
}

interface RecentUser {
  id: string;
  label: string;
  image_url: string;
  email: string | null;
  created_at: number;
}

export const statsQuery = resource<InstanceStatsJSON>(["stats"], "/stats");
export const recentUsersQuery = resource<{ data: RecentUser[] }>(["users", "recent"], "/stats/recent_users");
export const recentSessionsQuery = resource<{ data: RecentSession[] }>(["sessions", "recent"], "/stats/recent_sessions");

export const userQuery = (id: string) => resource<UserJSON>(["user", id], `/users/${id}`);
export const organizationQuery = (id: string) => resource<OrganizationJSON>(["organization", id], `/organizations/${id}`);

function list<T>(key: string, path: string) {
  return resource<{ data: T[]; total_count: number }>([key, path], path);
}

export function usersQuery({ page, limit, query, orderBy, filters }: TableValues) {
  const banned = filters.banned === "true";
  const anonymous = filters.is_anonymous;
  return list<UserJSON>("users", usersListPath({
    page, limit, query, orderBy,
    banned,
    locked: !banned && filters.locked === "true",
    mfa: filters.mfa === "true",
    isAnonymous: anonymous === "true" ? true : anonymous === "false" ? false : undefined,
    createdAfter: filters.created_after ? Number(filters.created_after) : undefined,
    createdBefore: filters.created_before ? Number(filters.created_before) : undefined,
  }));
}

function statusFilter(table: TableValues) {
  const status = table.filters.status;
  return status === "all" ? undefined : status;
}

export const sessionsQuery = (table: TableValues) => list<SessionJSON>("sessions", buildListPath("/sessions", {
  ...table, extra: { status: statusFilter(table), user_id: table.filters.user_id },
}));
export const invitationsQuery = (table: TableValues) => list<InvitationJSON>("invitations", buildListPath("/invitations", {
  ...table, extra: { status: statusFilter(table) },
}));
export const waitlistQuery = (table: TableValues) => list<WaitlistEntryJSON>("waitlist", buildListPath("/waitlist_entries", {
  ...table, extra: { status: statusFilter(table) },
}));
export const organizationsQuery = (table: TableValues) => list<OrganizationJSON>("organizations", buildListPath("/organizations", table));
export const apiKeysQuery = (orderBy: string) =>
  allPages<ApiKeyJSON>(["api_keys", orderBy], `/api_keys?order_by=${encodeURIComponent(orderBy)}`);

export const allowlistQuery = allPages<AllowlistIdentifierJSON>(["allowlist-identifiers"], "/allowlist_identifiers");
export const blocklistQuery = allPages<BlocklistIdentifierJSON>(["blocklist-identifiers"], "/blocklist_identifiers");
export const machinesQuery = allPages<M2MMachineJSON>(["m2m-machines"], "/m2m/machines");
export const tokensQuery = allPages<M2MTokenJSON>(["m2m-tokens"], "/m2m/tokens");
export const endpointsQuery = allPages<WebhookEndpointJSON>(["webhooks"], "/webhooks/endpoints");
export const jwtTemplatesQuery = allPages<JwtTemplateJSON>(["jwt_templates"], "/jwt_templates");
export const connectionsQuery = allPages<EnterpriseConnectionJSON>(["enterprise_connections"], "/enterprise_connections");
export const organizationRolesQuery = allPages<RoleJSON>(["roles", "roles-for-organizations"], "/roles?query=org%3A&order_by=key");
export const allOrganizationsQuery = allPages<OrganizationJSON>(["organizations", "all"], "/organizations");
export const applicationsQuery = allPages<OAuthApplicationJSON>(["oauth_applications"], "/oauth_applications");

export interface OidcDiscovery {
  issuer: string;
  authorization_endpoint?: string;
  token_endpoint?: string;
  userinfo_endpoint?: string;
  jwks_uri?: string;
  revocation_endpoint?: string;
  introspection_endpoint?: string;
  end_session_endpoint?: string;
  device_authorization_endpoint?: string;
}

export function discoveryQuery(apiBase = getApiUrl()) {
  // Discovery reports the endpoints clients reach, even behind the dev proxy.
  return queryOptions({
    queryKey: ["oidc-discovery", apiBase],
    queryFn: async (): Promise<OidcDiscovery | null> => {
      const response = await fetch(`${apiBase}/.well-known/openid-configuration`);
      if (!response.ok) return null;
      const body = (await response.json()) as OidcDiscovery;
      return typeof body?.issuer === "string" ? body : null;
    },
    staleTime: 5 * 60_000,
  });
}
