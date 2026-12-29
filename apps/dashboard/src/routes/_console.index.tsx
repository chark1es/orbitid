import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";
import OverviewPage from "../pages/overview";

export const Route = createFileRoute("/_console/")({
  head: consoleHead,
  component: OverviewPage,
});
