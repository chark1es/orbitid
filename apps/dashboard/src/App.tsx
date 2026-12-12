import { Suspense } from "react";
import { Route, Routes } from "react-router-dom";
import { AppShell } from "./components/layout/app-shell";
import { RequireAuth } from "./lib/auth";
import { RequireOrganizations } from "./components/shared/feature-locked";
import { PageSkeleton } from "./components/shared/page-skeleton";
import { PageFallback } from "./lib/lazy-page";
import { CONSOLE_ROUTES, isPublicRoute, LoginPage, preloadRoute, PUBLIC_ROUTES } from "./pages";

/**
 * Starts downloading the first screen while the session check is still in flight: the page at this URL when the
 * console is open, the sign-in page when it is not. Runs once, when the app's code is evaluated.
 */
function preloadFirstScreen() {
  if (typeof window === "undefined") return;
  const here = window.location.pathname;
  const pending = window.__ORBITID_BOOT__?.status;
  if (!pending || isPublicRoute(here)) {
    preloadRoute(here);
    return;
  }
  pending.then(
    (status) => {
      const open = typeof status === "object" && status !== null && "operator_session" in status && Boolean(status.operator_session);
      if (open) preloadRoute(here);
      else LoginPage.preload();
    },
    () => preloadRoute(here),
  );
}
preloadFirstScreen();

function RouteLoader() {
  return (
    <div className="min-h-svh bg-background">
      <div className="mx-auto w-full max-w-[1280px] px-6 py-10">
        <PageSkeleton rows={2} label="Loading dashboard" />
      </div>
    </div>
  );
}

function NotFound() {
  return (
    <div className="flex flex-col items-center gap-2 py-24 text-center">
      <p className="text-sm font-medium">Page not found</p>
      <p className="text-sm text-muted-foreground">That route does not exist in the dashboard.</p>
    </div>
  );
}

export default function App() {
  return (
    <PageFallback.Provider value={<RouteLoader />}>
      <Suspense fallback={<RouteLoader />}>
        <Routes>
          {PUBLIC_ROUTES.map(([path, Page]) => (
            <Route key={path} path={path} element={<Page />} />
          ))}
          <Route
            element={
              <RequireAuth>
                <AppShell />
              </RequireAuth>
            }
          >
            {CONSOLE_ROUTES.map(([path, Page, organizationTitle]) => {
              const element = organizationTitle ? (
                <RequireOrganizations title={organizationTitle}><Page /></RequireOrganizations>
              ) : <Page />;
              return path === "/" ? (
                <Route key={path} index element={element} />
              ) : (
                <Route key={path} path={path} element={element} />
              );
            })}
            <Route path="*" element={<NotFound />} />
          </Route>
        </Routes>
      </Suspense>
    </PageFallback.Provider>
  );
}
