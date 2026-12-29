import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";
import JwtTemplatesPage from "../pages/jwt-templates";

export const Route = createFileRoute("/_console/jwt-templates")({
  head: consoleHead,
  component: JwtTemplatesPage,
});
