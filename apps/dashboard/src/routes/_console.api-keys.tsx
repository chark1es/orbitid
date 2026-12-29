import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";
import { tableSearch } from "../lib/search";
import ApiKeysPage from "../pages/api-keys";

export const Route = createFileRoute("/_console/api-keys")({
  head: consoleHead,
  validateSearch: tableSearch,
  component: ApiKeysPage,
});
