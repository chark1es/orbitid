import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";
import { statusSearch, statusDeps } from "../lib/search";
import { waitlistQuery } from "../lib/page-queries";
import WaitlistPage from "../pages/waitlist";

export const Route = createFileRoute("/_console/waitlist")({
  head: consoleHead,
  validateSearch: statusSearch,
  loaderDeps: statusDeps,
  loader: ({ context, deps }) => {
    void context.queryClient.prefetchQuery(waitlistQuery(deps));
  },
  component: WaitlistPage,
});
