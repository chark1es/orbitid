import { limitFromParam, pageFromParam } from "./query";

export interface TableStateOptions {
  limit?: number;
  orderBy?: string;
  /** Extra query-string keys this table owns (filters). */
  filterKeys?: string[];
}

export const userFilters = ["banned", "locked", "mfa", "is_anonymous", "created_after", "created_before"];
export const statusFilters = ["status"];
export const sessionFilters = ["status", "user_id"];

/** Shared by route loaders and table controls, including the first-value rule for repeated filters. */
export function tableValues(params: URLSearchParams, options: TableStateOptions = {}) {
  return {
    page: pageFromParam(params.get("page")),
    limit: limitFromParam(params.get("limit"), options.limit),
    query: params.get("query") ?? "",
    orderBy: params.get("order_by") ?? options.orderBy ?? "-created_at",
    filters: Object.fromEntries((options.filterKeys ?? []).map((key) => [key, params.get(key) ?? ""])),
  };
}

export type TableValues = ReturnType<typeof tableValues>;
