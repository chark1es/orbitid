import * as React from "react";
import { Outlet, useRouterState } from "@tanstack/react-router";
import Loading from "./loading";

const section = (pathname: string) => pathname.split("/")[1];

/**
 * The current page, or the loading screen once opening another one takes a moment. A step inside a widget, such as
 * `/sign-in/factor-one`, is not another page. Route-level pending components would put each page in a boundary of its
 * own, which can hydrate after the browser SDK has replaced the server's session snapshot.
 */
export function PageOutlet() {
  const opening = useRouterState({
    select: ({ status, location, resolvedLocation }) =>
      status === "pending" && !!resolvedLocation && section(location.pathname) !== section(resolvedLocation.pathname),
  });
  const [slow, setSlow] = React.useState(false);
  React.useEffect(() => {
    if (!opening) return;
    const timer = setTimeout(() => setSlow(true), 300);
    return () => {
      clearTimeout(timer);
      setSlow(false);
    };
  }, [opening]);
  return opening && slow ? <Loading /> : <Outlet />;
}
