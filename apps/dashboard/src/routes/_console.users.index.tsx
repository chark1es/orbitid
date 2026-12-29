import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";
import { usersSearch } from "../lib/search";
import UsersPage from "../pages/users";

export const Route = createFileRoute("/_console/users/")({
  head: consoleHead,
  validateSearch: usersSearch,
  component: UsersPage,
});
