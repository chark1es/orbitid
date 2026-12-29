import { useCallback, useRef } from "react";
import { useLocation, useMatch, useRouter } from "@tanstack/react-router";

const samePath = (a: string, b: string) =>
  a.replace(/\/+$/, "").toLowerCase() === b.replace(/\/+$/, "").toLowerCase();

/**
 * The location of the page that calls this. `useLocation` moves on as soon as navigation starts, while the old page is
 * still on screen. A page that reads it then would apply the next page's search, or write its own to the next URL.
 */
export function usePageLocation() {
  const router = useRouter();
  const location = useLocation();
  const matched = useMatch({ strict: false, shouldThrow: false, select: (match) => match.pathname });
  const page = useRef(matched);
  if (matched !== undefined) page.current = matched;
  const shown = useRef(location);
  if (page.current === undefined || samePath(location.pathname, page.current)) shown.current = location;
  /** False once another page is being opened. */
  const isCurrent = useCallback(
    () => page.current === undefined || samePath(router.latestLocation.pathname, page.current),
    [router],
  );
  return { location: shown.current, isCurrent };
}
