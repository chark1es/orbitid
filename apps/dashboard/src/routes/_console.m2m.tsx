import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";
import { machinesQuery, tokensQuery } from "../lib/page-queries";
import M2mPage from "../pages/m2m";

export const Route = createFileRoute("/_console/m2m")({
  head: consoleHead,
  loader: ({ context }) => {
    void context.queryClient.startPageQuery(machinesQuery);
    void context.queryClient.startPageQuery(tokensQuery);
  },
  component: M2mPage,
});
