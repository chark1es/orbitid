import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";
import SettingsSocialPage from "../pages/settings-social";

export const Route = createFileRoute("/_console/settings/social")({
  head: consoleHead,
  component: SettingsSocialPage,
});
