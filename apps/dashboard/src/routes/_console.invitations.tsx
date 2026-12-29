import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";
import { statusSearch } from "../lib/search";
import InvitationsPage from "../pages/invitations";

export const Route = createFileRoute("/_console/invitations")({
  head: consoleHead,
  validateSearch: statusSearch,
  component: InvitationsPage,
});
