import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";
import AuditLogsPage from "../pages/audit-logs";

export const Route = createFileRoute("/_console/audit-logs")({
  head: consoleHead,
  component: AuditLogsPage,
});
