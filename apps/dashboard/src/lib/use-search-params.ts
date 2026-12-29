import { useCallback, useMemo } from "react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { parseSearch, stringifySearch } from "./search";

/** URLSearchParams keeps the order of unknown and repeated keys while editing one table filter or tab. */
export function useSearchParams() {
  const search = useLocation({ select: (location) => location.searchStr });
  const pathname = useLocation({ select: (location) => location.pathname });
  const params = useMemo(() => new URLSearchParams(search), [search]);
  const navigate = useNavigate();
  const replace = useCallback((next: URLSearchParams) => {
    // `to: "."` would resolve to the index route's own path and turn `/users` into `/users/`.
    void navigate({ href: pathname + stringifySearch(parseSearch(next.toString())), replace: true, resetScroll: false });
  }, [navigate, pathname]);
  return [params, replace] as const;
}
