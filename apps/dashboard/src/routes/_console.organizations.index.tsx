import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";
import { tableSearch } from "../lib/search";
import { RequireOrganizations } from "../components/shared/feature-locked";
import OrganizationsPage from "../pages/organizations";

export const Route = createFileRoute("/_console/organizations/")({
  head: consoleHead,
  validateSearch: tableSearch,
  component: () => <RequireOrganizations title="Organizations"><OrganizationsPage /></RequireOrganizations>,
});
