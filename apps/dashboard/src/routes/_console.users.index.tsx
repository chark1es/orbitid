import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";
import { usersSearch, userDeps } from "../lib/search";
import { usersQuery } from "../lib/page-queries";
import UsersPage from "../pages/users";

export const Route = createFileRoute("/_console/users/")({
  head: consoleHead,
  validateSearch: usersSearch,
  loaderDeps: userDeps,
  loader: ({ context, deps }) => {
    void context.queryClient.prefetchQuery(usersQuery(deps));
  },
  component: UsersPage,
});
