import { z } from "zod";
import { sessionFilters, statusFilters, tableValues, userFilters, type TableValues } from "./table-search";

// The Rust host disallows eval, including Zod’s otherwise caught feature probe.
z.config({ jitless: true });

// The router spreads validated search before canonicalizing. Carry the original byte order through
// those copies without claiming a string key that could belong to an OAuth or SDK parameter.
const original = Symbol("originalSearch");
type Source = { [original]?: { raw: string; normalized: string } };
type Search = Record<string, string | string[]> & Source;

export function parseSearch(input: string): Search {
  const search: Search = Object.create(null);
  for (const [key, value] of new URLSearchParams(input)) {
    const previous = search[key];
    if (previous === undefined) search[key] = value;
    else if (Array.isArray(previous)) previous.push(value);
    else search[key] = [previous, value];
  }
  const raw = input && !input.startsWith("?") ? `?${input}` : input;
  const normalized = encode(search);
  if (normalized !== raw) search[original] = { raw, normalized };
  return search;
}

export function stringifySearch(search: Record<string, unknown> & Source): string {
  const encoded = encode(search);
  const source = search[original];
  return source?.normalized === encoded ? source.raw : encoded;
}

function encode(search: Record<string, unknown>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(search)) {
    for (const entry of Array.isArray(value) ? value : [value]) {
      if (entry != null) params.append(key, String(entry));
    }
  }
  return params.size ? `?${params}` : "";
}

export function firstParam(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

const param = z.union([z.string(), z.array(z.string())]).optional().catch(undefined);
export const publicSearch = z.looseObject({
  transfer: param, identifier: param, redirect_url: param, login_hint: param, fresh: param,
});
export const detailSearch = z.object({ tab: param });
export const tableSearch = z.object({ page: param, limit: param, query: param, order_by: param });
export const statusSearch = tableSearch.extend({ status: param });
export const sessionsSearch = statusSearch.extend({ user_id: param });
export const usersSearch = tableSearch.extend({
  banned: param, locked: param, mfa: param, is_anonymous: param, created_after: param, created_before: param,
  create: param,
});

/** Keep loader dependencies serializable and independent of unrelated search keys. */
function tableDeps<Filter extends string = never>(
  filterKeys: readonly Filter[] = [],
): (options: { search: z.output<typeof tableSearch> }) => TableValues<Filter> {
  return ({ search }) => tableValues(new URLSearchParams(stringifySearch(search)), { filterKeys });
}
export const listDeps = tableDeps();
export const statusDeps = tableDeps(statusFilters);
export const sessionDeps = tableDeps(sessionFilters);
export const userDeps = tableDeps(userFilters);
