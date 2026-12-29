import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";
import WebhooksPage from "../pages/webhooks";

export const Route = createFileRoute("/_console/webhooks")({
  head: consoleHead,
  component: WebhooksPage,
});
