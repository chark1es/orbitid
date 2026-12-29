import { createFileRoute, redirect } from "@tanstack/react-router";
import { AppShell } from "../components/layout/app-shell";
import { RequireAuth } from "../lib/auth";
import { instanceQuery } from "../lib/instance";

export const Route = createFileRoute("/_console")({
  ssr: false,
  beforeLoad: async ({ context, location }) => {
    await context.session.ready();
    if (!context.session.snapshot().status?.operator_session) {
      throw redirect({ to: "/login", replace: true, state: { from: location.pathname + location.searchStr } });
    }
  },
  loader: ({ context }) => {
    void context.queryClient.startPageQuery(instanceQuery);
  },
  component: () => <RequireAuth><AppShell /></RequireAuth>,
});
