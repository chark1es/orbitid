import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";
import { statusSearch } from "../lib/search";
import WaitlistPage from "../pages/waitlist";

export const Route = createFileRoute("/_console/waitlist")({
  head: consoleHead,
  validateSearch: statusSearch,
  component: WaitlistPage,
});
