import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";
import { usersSearch, userDeps } from "../lib/search";
import { usersQuery } from "../lib/page-queries";
import UsersPage from "../pages/users";

export const Route = createFileRoute("/_console/users/")({
  head: consoleHead,
  validateSearch: usersSearch,
  loaderDeps: userDeps,
  loader: ({ context, deps, cause }) => {
    // On a new filter or page the table on screen asks itself, and two askers would repeat a refused request.
    if (cause === "stay") return;
    void context.queryClient.startPageQuery(usersQuery(deps));
  },
  component: UsersPage,
});
