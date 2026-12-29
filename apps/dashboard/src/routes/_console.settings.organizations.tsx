import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";
import { organizationRolesQuery } from "../lib/page-queries";
import SettingsOrganizationsPage from "../pages/settings-organizations";

export const Route = createFileRoute("/_console/settings/organizations")({
  head: consoleHead,
  loader: ({ context }) => {
    void context.queryClient.startPageQuery(organizationRolesQuery);
  },
  component: SettingsOrganizationsPage,
});
