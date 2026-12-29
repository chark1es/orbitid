import type { QueryClient } from "@tanstack/react-query";
import type { OrganizationMembershipJSON } from "@orbitid/shared";
import { api, apiAllPages, useApi } from "./api";

export const DEFAULT_ORG_ROLES = [
  { key: "org:admin", name: "Admin" },
  { key: "org:member", name: "Member" },
] as const;

export async function deleteOrganization(client: QueryClient, orgId: string) {
  await api("DELETE", `/organizations/${orgId}`);
  // Deleting the organization also deletes its local role definitions.
  client.removeQueries({ queryKey: ["org-roles", orgId] });
  await Promise.all([
    client.invalidateQueries({ queryKey: ["roles"] }),
    client.invalidateQueries({ queryKey: ["organizations"] }),
  ]);
}

export interface OrganizationRoleOption {
  key: string;
  name: string;
  organization_id?: string | null;
}

/** Role set for the org's role dropdowns; falls back to the two system roles if the endpoint is unavailable. */
export function useOrganizationRoles(orgId: string | undefined) {
  const path = `/organizations/${orgId}/roles?order_by=key`;
  const query = useApi<{ data: OrganizationRoleOption[] }>(
    ["org-roles", orgId],
    path,
    { enabled: !!orgId, queryFn: ({ signal }) => apiAllPages<OrganizationRoleOption>(path, { signal }) },
  );
  const roles = (query.data?.data ?? [])
    .filter((role) => role.key.startsWith("org:") && (role.organization_id == null || role.organization_id === orgId));
  return { roles: roles.length ? roles : DEFAULT_ORG_ROLES.map((role) => ({ ...role })), isLoading: query.isLoading };
}

export function roleLabel(roleKey: string): string {
  return DEFAULT_ORG_ROLES.find((role) => role.key === roleKey)?.name ?? roleKey.replace(/^org:/, "").replace(/[_-]/g, " ");
}

export function membershipUser(membership: OrganizationMembershipJSON) {
  return {
    id: membership.public_user_data.user_id,
    name:
      [membership.public_user_data.first_name, membership.public_user_data.last_name].filter(Boolean).join(" ") ||
      membership.public_user_data.identifier ||
      membership.public_user_data.user_id,
    email: membership.public_user_data.identifier,
    imageUrl: membership.public_user_data.image_url,
  };
}
