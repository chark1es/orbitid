import { useCallback, useMemo } from "react";
import { useNavigate } from "@tanstack/react-router";
import { usePageLocation } from "./page-location";
import { parseSearch, stringifySearch } from "./search";

/** URLSearchParams keeps the order of unknown and repeated keys while editing one table filter or tab. */
export function useSearchParams() {
  const navigate = useNavigate();
  const { location: { pathname, searchStr }, isCurrent } = usePageLocation();
  const params = useMemo(() => new URLSearchParams(searchStr), [searchStr]);
  const replace = useCallback((next: URLSearchParams) => {
    // A debounced filter can arrive after another page was opened.
    if (!isCurrent()) return;
    // `to: "."` would resolve to the index route's own path and turn `/users` into `/users/`.
    void navigate({ href: pathname + stringifySearch(parseSearch(next.toString())), replace: true, resetScroll: false });
  }, [navigate, pathname, isCurrent]);
  return [params, replace] as const;
}
