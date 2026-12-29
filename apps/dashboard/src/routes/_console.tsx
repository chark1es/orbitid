import { createFileRoute, redirect } from "@tanstack/react-router";
import { AppShell } from "../components/layout/app-shell";
import { RequireAuth } from "../lib/auth";

export const Route = createFileRoute("/_console")({
  ssr: false,
  beforeLoad: async ({ context, location }) => {
    await context.session.ready();
    if (!context.session.snapshot().status?.operator_session) {
      throw redirect({ to: "/login", replace: true, state: { from: location.pathname + location.searchStr } });
    }
  },
  component: () => <RequireAuth><AppShell /></RequireAuth>,
});
