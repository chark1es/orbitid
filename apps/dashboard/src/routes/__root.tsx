import type { ReactNode } from "react";
import { createRootRouteWithContext, HeadContent, Outlet, Scripts, useHydrated } from "@tanstack/react-router";
import { ThemeProvider } from "@orbitid/ui";
import { BootHead } from "../components/layout/boot-head";
import { DashboardToaster } from "../components/layout/dashboard-toaster";
import { FaviconSync } from "../components/layout/favicon-sync";
import { CheckingSession, type Session } from "../lib/auth";
import type { DashboardQueryClient } from "../lib/query-client";
import stylesheet from "../index.css?url";

export const Route = createRootRouteWithContext<{ queryClient: DashboardQueryClient; session: Session }>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1.0" },
      { name: "color-scheme", content: "light dark" },
      { title: "OrbitID" },
      { name: "description", content: "Dashboard for a self-hosted OrbitID instance" },
    ],
    links: stylesheet ? [{ rel: "stylesheet", href: stylesheet }] : [],
  }),
  shellComponent: Document,
  component: Root,
});

/** The page can be ready before React hydrates, so the first render has to repeat the prerendered shell. */
function Root() {
  return useHydrated() ? <Outlet /> : <CheckingSession />;
}

function Document({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <HeadContent />
        <BootHead />
      </head>
      <body>
        <div id="root">
          <ThemeProvider defaultTheme="system" storageKey="orbitid-theme">
            <FaviconSync />
            {children}
            <DashboardToaster />
          </ThemeProvider>
        </div>
        <Scripts />
      </body>
    </html>
  );
}
