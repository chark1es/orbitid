import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";
import { detailSearch } from "../lib/search";
import { RequireOrganizations } from "../components/shared/feature-locked";
import OrganizationDetailPage from "../pages/organization-detail";

export const Route = createFileRoute("/_console/organizations/$id")({
  head: consoleHead,
  validateSearch: detailSearch,
  component: () => <RequireOrganizations title="Organization"><OrganizationDetailPage /></RequireOrganizations>,
});
