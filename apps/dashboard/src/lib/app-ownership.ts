import type { OrganizationJSON } from "@orbitid/shared";
import { useQuery } from "@tanstack/react-query";
import { allOrganizationsQuery, applicationsQuery } from "./page-queries";

/** Every organization, for owner pickers and owner labels. Shares the `organizations` cache prefix. */
export function useAllOrganizations(enabled = true) {
  const query = useQuery({ ...allOrganizationsQuery, enabled, retryOnMount: true });
  return { ...query, organizations: query.data?.data ?? [] };
}

/** Every OAuth application. Shares the cache key the OAuth applications page refetches. */
export function useAllOAuthApplications(enabled = true) {
  const query = useQuery({ ...applicationsQuery, enabled, retryOnMount: true });
  return { ...query, applications: query.data?.data ?? [] };
}

/** The owner shown for an application: the organization's name, or "Instance-wide" for applications any user may use. */
export function ownerLabel(organizationId: string | null | undefined, organizations: OrganizationJSON[]): string {
  if (!organizationId) return "Instance-wide";
  return organizations.find((organization) => organization.id === organizationId)?.name ?? organizationId;
}
