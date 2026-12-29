import type { z } from "zod";
import { limitFromParam, pageFromParam } from "./query";
import type { sessionsSearch, statusSearch, usersSearch } from "./search";

export interface TableStateOptions<Filter extends string = string> {
  limit?: number;
  orderBy?: string;
  /** Extra query-string keys this table owns (filters). */
  filterKeys?: readonly Filter[];
}

type FiltersOf<Schema extends z.ZodType> = readonly (keyof z.output<Schema> & string)[];
export const userFilters = [
  "banned", "locked", "mfa", "is_anonymous", "created_after", "created_before",
] as const satisfies FiltersOf<typeof usersSearch>;
export const statusFilters = ["status"] as const satisfies FiltersOf<typeof statusSearch>;
export const sessionFilters = ["status", "user_id"] as const satisfies FiltersOf<typeof sessionsSearch>;
export type UserFilter = (typeof userFilters)[number];
export type StatusFilter = (typeof statusFilters)[number];
export type SessionFilter = (typeof sessionFilters)[number];

/** The table state in a page's search. The first value of a repeated filter counts. */
export function tableValues<Filter extends string = never>(params: URLSearchParams, options: TableStateOptions<Filter> = {}) {
  return {
    page: pageFromParam(params.get("page")),
    limit: limitFromParam(params.get("limit"), options.limit),
    query: params.get("query") ?? "",
    orderBy: params.get("order_by") ?? options.orderBy ?? "-created_at",
    filters: Object.fromEntries((options.filterKeys ?? []).map((key) => [key, params.get(key) ?? ""])) as Record<Filter, string>,
  };
}

export type TableValues<Filter extends string = never> = ReturnType<typeof tableValues<Filter>>;
