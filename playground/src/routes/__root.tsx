import { buildAuthUrl, getPublicEnv } from "@orbitid/tanstack-start";
import type { QueryClient } from "@tanstack/react-query";
import { createRootRouteWithContext, HeadContent, redirect, Scripts } from "@tanstack/react-router";
import { PlaygroundLayout } from "@/components/playground-layout";
import NotFound from "@/components/not-found";
import { ThemeProvider } from "@/components/theme-provider";
import { protectedPaths } from "@/lib/protected-paths";
import { refreshSession } from "@/lib/refresh-session";
import { shellQuery } from "@/lib/shell";
import stylesheet from "@/globals.css?url";

const THEME_SCRIPT = `try{var t=localStorage.getItem("orbitid-playground-theme");if(t==="dark"){document.documentElement.classList.add("dark")}}catch(e){}`;

const guarded = (pathname: string) => !import.meta.env.SSR && protectedPaths.test(pathname);

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "OrbitID test site" },
      {
        name: "description",
        content: "Exercise a running OrbitID instance: sign-in, sessions, organizations, webhooks and the Backend API.",
      },
    ],
    links: [{ rel: "stylesheet", href: stylesheet }],
  }),
  shouldReload: true,
  // A client transition runs middleware on the RPC URL, not the destination, so guard the page here. The router may
  // hand one navigation's pending loader to the next. It runs beforeLoad for each.
  beforeLoad: async ({ context, location }) => {
    if (!guarded(location.pathname)) return;
    // A read already under way can predate a sign-in.
    await context.queryClient.cancelQueries({ queryKey: shellQuery.queryKey });
    let { initialState } = await context.queryClient.query(shellQuery);
    if (initialState.userId) return;
    // The token expired but the session may be live. Renew it here: a document load would race the provider's renewal.
    if (initialState.status === "handshake" && (await refreshSession())) {
      ({ initialState } = await context.queryClient.query(shellQuery));
      if (initialState.userId) return;
    }
    const back = new URL(location.href, window.location.origin);
    // Load the document: a sign-in widget that is already mounted keeps its old step and return URL.
    throw redirect({ href: buildAuthUrl(getPublicEnv().signInUrl, back.href), reloadDocument: true });
  },
  loader: async ({ context, location }) => {
    // The guard has just read it.
    if (!guarded(location.pathname)) await context.queryClient.query(shellQuery);
  },
  shellComponent: Document,
  notFoundComponent: () => (
    <PlaygroundLayout>
      <NotFound />
    </PlaygroundLayout>
  ),
});

function Document({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
        <HeadContent />
      </head>
      <body>
        <ThemeProvider>{children}</ThemeProvider>
        <Scripts />
      </body>
    </html>
  );
}
