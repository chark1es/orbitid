import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";
import { endpointsQuery } from "../lib/page-queries";
import WebhooksPage from "../pages/webhooks";

export const Route = createFileRoute("/_console/webhooks")({
  head: consoleHead,
  loader: ({ context }) => {
    void context.queryClient.prefetchQuery(endpointsQuery);
  },
  component: WebhooksPage,
});
