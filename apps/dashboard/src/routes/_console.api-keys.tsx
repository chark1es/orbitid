import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";
import { firstParam, tableSearch } from "../lib/search";
import { apiKeysQuery } from "../lib/page-queries";
import ApiKeysPage from "../pages/api-keys";

export const Route = createFileRoute("/_console/api-keys")({
  head: consoleHead,
  validateSearch: tableSearch,
  loaderDeps: ({ search }) => ({ orderBy: firstParam(search.order_by) ?? "-created_at" }),
  loader: ({ context, deps, cause }) => {
    // On a new filter or page the table on screen asks itself, and two askers would repeat a refused request.
    if (cause === "stay") return;
    void context.queryClient.startPageQuery(apiKeysQuery(deps.orderBy));
  },
  component: ApiKeysPage,
});
