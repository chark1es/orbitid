import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";
import { detailSearch } from "../lib/search";
import { RequireOrganizations } from "../components/shared/feature-locked";
import { instanceQuery } from "../lib/instance";
import { organizationQuery } from "../lib/page-queries";
import OrganizationDetailPage from "../pages/organization-detail";

export const Route = createFileRoute("/_console/organizations/$id")({
  head: consoleHead,
  validateSearch: detailSearch,
  loader: ({ context, params }) => {
    // On a cold cache the feature gate mounts the query once settings confirm access.
    if (!context.queryClient.getQueryData(instanceQuery.queryKey)?.organizations?.enabled) return;
    void context.queryClient.startPageQuery(organizationQuery(params.id));
  },
  component: () => <RequireOrganizations title="Organization"><OrganizationDetailPage /></RequireOrganizations>,
});
