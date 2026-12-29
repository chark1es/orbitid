import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";
import { applicationsQuery, allOrganizationsQuery, discoveryQuery } from "../lib/page-queries";
import OAuthAppsPage from "../pages/oauth-apps";

export const Route = createFileRoute("/_console/oauth-apps")({
  head: consoleHead,
  loader: ({ context }) => {
    void context.queryClient.startPageQuery(applicationsQuery);
    void context.queryClient.startPageQuery(allOrganizationsQuery);
    void context.queryClient.startPageQuery(discoveryQuery());
  },
  component: OAuthAppsPage,
});
