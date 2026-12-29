import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";
import { statusSearch, statusDeps } from "../lib/search";
import { invitationsQuery } from "../lib/page-queries";
import InvitationsPage from "../pages/invitations";

export const Route = createFileRoute("/_console/invitations")({
  head: consoleHead,
  validateSearch: statusSearch,
  loaderDeps: statusDeps,
  loader: ({ context, deps, cause }) => {
    // On a new filter or page the table on screen asks itself, and two askers would repeat a refused request.
    if (cause === "stay") return;
    void context.queryClient.startPageQuery(invitationsQuery(deps));
  },
  component: InvitationsPage,
});
