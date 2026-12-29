import { createFileRoute } from "@tanstack/react-router";
import { userFilters } from "../lib/table-search";
import { consoleHead } from "../components/layout/console-head";
import { usersSearch, tableDeps } from "../lib/search";
import { usersQuery } from "../lib/page-queries";
import UsersPage from "../pages/users";

export const Route = createFileRoute("/_console/users/")({
  head: consoleHead,
  validateSearch: usersSearch,
  loaderDeps: tableDeps(userFilters),
  loader: ({ context, deps }) => {
    void context.queryClient.prefetchQuery(usersQuery(deps));
  },
  component: UsersPage,
});
