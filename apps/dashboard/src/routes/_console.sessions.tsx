import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";
import { sessionsSearch } from "../lib/search";
import SessionsPage from "../pages/sessions";

export const Route = createFileRoute("/_console/sessions")({
  head: consoleHead,
  validateSearch: sessionsSearch,
  component: SessionsPage,
});
