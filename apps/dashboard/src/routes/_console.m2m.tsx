import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";
import M2mPage from "../pages/m2m";

export const Route = createFileRoute("/_console/m2m")({
  head: consoleHead,
  component: M2mPage,
});
