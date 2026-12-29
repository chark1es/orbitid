import { functionalUpdate, type OnChangeFn, type SortingState } from "@tanstack/react-table";
import { useCallback, useMemo } from "react";
import { useSearchParams } from "./use-search-params";
import { tableValues, type TableStateOptions } from "./table-search";

export type { TableStateOptions } from "./table-search";

/**
 * URL-as-state for paginated tables: page, limit, search, sort and filters live in the query string so
 * links, reloads and the back button all preserve the view.
 */
export function useTableState<Filter extends string = never>(options: TableStateOptions<Filter> = {}) {
  const [searchParams, setSearchParams] = useSearchParams();
  const defaultLimit = options.limit ?? 20;
  const defaultOrderBy = options.orderBy ?? "-created_at";

  const { page, limit, query, orderBy, filters } = useMemo(
    () => tableValues(searchParams, { limit: defaultLimit, orderBy: defaultOrderBy, filterKeys: options.filterKeys }),
    [searchParams, defaultLimit, defaultOrderBy, options.filterKeys],
  );
  const columnFilters = useMemo(() => Object.entries<string>(filters)
    .filter(([, value]) => value !== "")
    .map(([id, value]) => ({ id, value })), [filters]);

  const apply = useCallback(
    (patch: Record<string, string | number | boolean | null | undefined>, opts: { keepPage?: boolean } = {}) => {
      const next = new URLSearchParams(searchParams);
      for (const [key, value] of Object.entries(patch)) {
        if (value === undefined || value === null || value === "" || value === false) next.delete(key);
        else next.set(key, String(value));
      }
      if (!opts.keepPage) next.delete("page");
      setSearchParams(next);
    },
    [searchParams, setSearchParams],
  );

  const setPage = useCallback(
    (value: number) => apply({ page: value > 1 ? value : null }, { keepPage: true }),
    [apply],
  );
  const setLimit = useCallback((value: number) => apply({ limit: value === defaultLimit ? null : value }), [apply, defaultLimit]);
  const setQuery = useCallback((value: string) => apply({ query: value.trim() || null }), [apply]);
  const setFilter = useCallback((key: Filter, value: string | null) => apply({ [key]: value }), [apply]);

  const sorting = useMemo<SortingState>(() => orderBy
    ? [{ id: orderBy.replace(/^-/, ""), desc: orderBy.startsWith("-") }]
    : [], [orderBy]);
  const onSortingChange = useCallback<OnChangeFn<SortingState>>((update) => {
    const [sort] = functionalUpdate(update, sorting);
    if (sort) apply({ order_by: sort.desc ? `-${sort.id}` : sort.id });
  }, [apply, sorting]);

  const reset = useCallback(() => {
    const next = new URLSearchParams();
    if (limit !== defaultLimit) next.set("limit", String(limit));
    if (defaultOrderBy) next.set("order_by", defaultOrderBy);
    setSearchParams(next);
  }, [defaultOrderBy, defaultLimit, limit, setSearchParams]);

  const filter = useCallback((key: Filter) => searchParams.get(key) ?? "", [searchParams]);
  const filterKeys = options.filterKeys ?? [];
  const hasFilters = filterKeys.some((key) => !!filter(key)) || !!query;

  return {
    searchParams,
    page,
    limit,
    offset: (page - 1) * limit,
    query,
    orderBy,
    sorting,
    columnFilters,
    setPage,
    setLimit,
    setQuery,
    setFilter,
    onSortingChange,
    reset,
    filter,
    filters,
    hasFilters,
  };
}
