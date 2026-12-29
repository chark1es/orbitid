import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";
import { connectionsQuery } from "../lib/page-queries";
import EnterpriseSsoPage from "../pages/enterprise-sso";

export const Route = createFileRoute("/_console/enterprise-sso")({
  head: consoleHead,
  loader: ({ context }) => {
    void context.queryClient.startPageQuery(connectionsQuery);
  },
  component: EnterpriseSsoPage,
});
