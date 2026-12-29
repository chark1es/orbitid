import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";
import ConnectPage from "../pages/connect";

export const Route = createFileRoute("/_console/connect")({
  head: consoleHead,
  component: ConnectPage,
});
