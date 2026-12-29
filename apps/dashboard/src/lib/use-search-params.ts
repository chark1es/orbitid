import { useCallback, useMemo } from "react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { parseSearch } from "./search";

/** URLSearchParams keeps the order of unknown and repeated keys while editing one table filter or tab. */
export function useSearchParams() {
  const search = useLocation({ select: (location) => location.searchStr });
  const params = useMemo(() => new URLSearchParams(search), [search]);
  const navigate = useNavigate();
  const replace = useCallback((next: URLSearchParams) => {
    void navigate({ to: ".", search: parseSearch(next.toString()), replace: true, resetScroll: false });
  }, [navigate]);
  return [params, replace] as const;
}
