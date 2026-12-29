import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";
import SettingsSessionsPage from "../pages/settings-sessions";

export const Route = createFileRoute("/_console/settings/sessions")({
  head: consoleHead,
  component: SettingsSessionsPage,
});
