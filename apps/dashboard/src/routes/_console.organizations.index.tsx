import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";
import { tableSearch, tableDeps } from "../lib/search";
import { RequireOrganizations } from "../components/shared/feature-locked";
import { instanceQuery } from "../lib/instance";
import { organizationsQuery } from "../lib/page-queries";
import OrganizationsPage from "../pages/organizations";

export const Route = createFileRoute("/_console/organizations/")({
  head: consoleHead,
  validateSearch: tableSearch,
  loaderDeps: tableDeps(),
  loader: ({ context, deps }) => {
    // On a cold cache the feature gate mounts the query once settings confirm access.
    if (!context.queryClient.getQueryData(instanceQuery.queryKey)?.organizations?.enabled) return;
    void context.queryClient.prefetchQuery(organizationsQuery(deps));
  },
  component: () => <RequireOrganizations title="Organizations"><OrganizationsPage /></RequireOrganizations>,
});
