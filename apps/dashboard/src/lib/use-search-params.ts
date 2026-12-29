import { useCallback, useMemo, useRef } from "react";
import { useLocation, useMatch, useNavigate, useRouter } from "@tanstack/react-router";
import { parseSearch, stringifySearch } from "./search";

const samePath = (a: string, b: string) =>
  a.replace(/\/+$/, "").toLowerCase() === b.replace(/\/+$/, "").toLowerCase();

/** URLSearchParams keeps the order of unknown and repeated keys while editing one table filter or tab. */
export function useSearchParams() {
  const router = useRouter();
  const navigate = useNavigate();
  const search = useLocation({ select: (location) => location.searchStr });
  const pathname = useLocation({ select: (location) => location.pathname });
  // The location moves on as soon as navigation starts, while this page is still on screen. Until it unmounts, it
  // keeps its own search and drops late edits, such as a debounced filter, that would land on the next page.
  const matched = useMatch({ strict: false, shouldThrow: false, select: (match) => match.pathname });
  const page = useRef(matched);
  if (matched !== undefined) page.current = matched;
  const shown = useRef(search);
  if (page.current === undefined || samePath(pathname, page.current)) shown.current = search;
  const current = shown.current;

  const params = useMemo(() => new URLSearchParams(current), [current]);
  const replace = useCallback((next: URLSearchParams) => {
    const target = router.latestLocation.pathname;
    if (page.current !== undefined && !samePath(target, page.current)) return;
    // `to: "."` would resolve to the index route's own path and turn `/users` into `/users/`.
    void navigate({ href: target + stringifySearch(parseSearch(next.toString())), replace: true, resetScroll: false });
  }, [navigate, router]);
  return [params, replace] as const;
}
