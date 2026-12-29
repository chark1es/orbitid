import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";
import { tableSearch, listDeps } from "../lib/search";
import { RequireOrganizations } from "../components/shared/feature-locked";
import { instanceQuery } from "../lib/instance";
import { organizationsQuery } from "../lib/page-queries";
import OrganizationsPage from "../pages/organizations";

export const Route = createFileRoute("/_console/organizations/")({
  head: consoleHead,
  validateSearch: tableSearch,
  loaderDeps: listDeps,
  loader: ({ context, deps, cause }) => {
    // On a new filter or page the table on screen asks itself, and two askers would repeat a refused request.
    if (cause === "stay") return;
    // On a cold cache the feature gate mounts the query once settings confirm access.
    if (!context.queryClient.getQueryData(instanceQuery.queryKey)?.organizations?.enabled) return;
    void context.queryClient.startPageQuery(organizationsQuery(deps));
  },
  component: () => <RequireOrganizations title="Organizations"><OrganizationsPage /></RequireOrganizations>,
});
