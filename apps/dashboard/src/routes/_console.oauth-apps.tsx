import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";
import OAuthAppsPage from "../pages/oauth-apps";

export const Route = createFileRoute("/_console/oauth-apps")({
  head: consoleHead,
  component: OAuthAppsPage,
});
