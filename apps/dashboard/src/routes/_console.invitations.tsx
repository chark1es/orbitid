import { createFileRoute } from "@tanstack/react-router";
import { statusFilters } from "../lib/table-search";
import { consoleHead } from "../components/layout/console-head";
import { statusSearch, tableDeps } from "../lib/search";
import { invitationsQuery } from "../lib/page-queries";
import InvitationsPage from "../pages/invitations";

export const Route = createFileRoute("/_console/invitations")({
  head: consoleHead,
  validateSearch: statusSearch,
  loaderDeps: tableDeps(statusFilters),
  loader: ({ context, deps }) => {
    void context.queryClient.prefetchQuery(invitationsQuery(deps));
  },
  component: InvitationsPage,
});
