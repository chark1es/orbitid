import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";
import RolesPage from "../pages/roles-permissions";

export const Route = createFileRoute("/_console/roles")({
  head: consoleHead,
  component: RolesPage,
});
