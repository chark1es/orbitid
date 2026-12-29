import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";
import { detailSearch } from "../lib/search";
import { userQuery } from "../lib/page-queries";
import UserDetailPage from "../pages/user-detail";

export const Route = createFileRoute("/_console/users/$id")({
  head: consoleHead,
  validateSearch: detailSearch,
  loader: ({ context, params }) => {
    void context.queryClient.startPageQuery(userQuery(params.id));
  },
  component: UserDetailPage,
});
