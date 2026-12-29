import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";
import { allowlistQuery, blocklistQuery } from "../lib/page-queries";
import RestrictionsPage from "../pages/allow-block-lists";

export const Route = createFileRoute("/_console/restrictions")({
  head: consoleHead,
  loader: ({ context }) => {
    void context.queryClient.startPageQuery(allowlistQuery);
    void context.queryClient.startPageQuery(blocklistQuery);
  },
  component: RestrictionsPage,
});
