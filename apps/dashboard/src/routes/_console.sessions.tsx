import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";
import { sessionsSearch, sessionDeps } from "../lib/search";
import { sessionsQuery } from "../lib/page-queries";
import SessionsPage from "../pages/sessions";

export const Route = createFileRoute("/_console/sessions")({
  head: consoleHead,
  validateSearch: sessionsSearch,
  loaderDeps: sessionDeps,
  loader: ({ context, deps, cause }) => {
    // On a new filter or page the table on screen asks itself, and two askers would repeat a refused request.
    if (cause === "stay") return;
    void context.queryClient.startPageQuery(sessionsQuery(deps));
  },
  component: SessionsPage,
});
