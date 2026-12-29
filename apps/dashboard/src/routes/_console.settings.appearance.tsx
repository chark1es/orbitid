import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";
import SettingsAppearancePage from "../pages/settings-appearance";

export const Route = createFileRoute("/_console/settings/appearance")({
  head: consoleHead,
  component: SettingsAppearancePage,
});
