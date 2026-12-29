import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";
import RestrictionsPage from "../pages/allow-block-lists";

export const Route = createFileRoute("/_console/restrictions")({
  head: consoleHead,
  component: RestrictionsPage,
});
