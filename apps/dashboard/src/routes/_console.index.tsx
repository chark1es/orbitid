import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";
import { healthQuery } from "../lib/instance";
import { statsQuery, recentUsersQuery, recentSessionsQuery } from "../lib/page-queries";
import OverviewPage from "../pages/overview";

export const Route = createFileRoute("/_console/")({
  head: consoleHead,
  loader: ({ context }) => {
    void context.queryClient.prefetchQuery(statsQuery);
    void context.queryClient.prefetchQuery(recentUsersQuery);
    void context.queryClient.prefetchQuery(recentSessionsQuery);
    void context.queryClient.prefetchQuery(healthQuery());
  },
  component: OverviewPage,
});
