import { createFileRoute } from "@tanstack/react-router";
import { sessionFilters } from "../lib/table-search";
import { consoleHead } from "../components/layout/console-head";
import { sessionsSearch, tableDeps } from "../lib/search";
import { sessionsQuery } from "../lib/page-queries";
import SessionsPage from "../pages/sessions";

export const Route = createFileRoute("/_console/sessions")({
  head: consoleHead,
  validateSearch: sessionsSearch,
  loaderDeps: tableDeps(sessionFilters),
  loader: ({ context, deps }) => {
    void context.queryClient.prefetchQuery(sessionsQuery(deps));
  },
  component: SessionsPage,
});
