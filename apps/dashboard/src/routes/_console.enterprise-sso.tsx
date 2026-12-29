import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";
import EnterpriseSsoPage from "../pages/enterprise-sso";

export const Route = createFileRoute("/_console/enterprise-sso")({
  head: consoleHead,
  component: EnterpriseSsoPage,
});
