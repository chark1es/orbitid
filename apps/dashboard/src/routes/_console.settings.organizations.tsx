import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";
import SettingsOrganizationsPage from "../pages/settings-organizations";

export const Route = createFileRoute("/_console/settings/organizations")({
  head: consoleHead,
  component: SettingsOrganizationsPage,
});
