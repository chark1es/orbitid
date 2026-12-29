import { createFileRoute } from "@tanstack/react-router";
import { statusFilters } from "../lib/table-search";
import { consoleHead } from "../components/layout/console-head";
import { statusSearch, tableDeps } from "../lib/search";
import { waitlistQuery } from "../lib/page-queries";
import WaitlistPage from "../pages/waitlist";

export const Route = createFileRoute("/_console/waitlist")({
  head: consoleHead,
  validateSearch: statusSearch,
  loaderDeps: tableDeps(statusFilters),
  loader: ({ context, deps }) => {
    void context.queryClient.prefetchQuery(waitlistQuery(deps));
  },
  component: WaitlistPage,
});
