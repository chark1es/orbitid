import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";
import SettingsAuthPage from "../pages/settings-auth";

export const Route = createFileRoute("/_console/settings/authentication")({
  head: consoleHead,
  component: SettingsAuthPage,
});
