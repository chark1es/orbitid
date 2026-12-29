import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";
import { sessionsSearch, sessionDeps } from "../lib/search";
import { sessionsQuery } from "../lib/page-queries";
import SessionsPage from "../pages/sessions";

export const Route = createFileRoute("/_console/sessions")({
  head: consoleHead,
  validateSearch: sessionsSearch,
  loaderDeps: sessionDeps,
  loader: ({ context, deps }) => {
    void context.queryClient.prefetchQuery(sessionsQuery(deps));
  },
  component: SessionsPage,
});
