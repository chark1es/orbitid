import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";
import { jwtTemplatesQuery } from "../lib/page-queries";
import JwtTemplatesPage from "../pages/jwt-templates";

export const Route = createFileRoute("/_console/jwt-templates")({
  head: consoleHead,
  loader: ({ context }) => {
    void context.queryClient.startPageQuery(jwtTemplatesQuery);
  },
  component: JwtTemplatesPage,
});
