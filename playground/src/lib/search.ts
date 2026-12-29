type Search = Record<string, string | string[]>;

/** Values stay plain strings, and a repeated key keeps all of them. */
export function parseSearch(input: string): Search {
  const search: Search = {};
  const params = new URLSearchParams(input);
  for (const key of new Set(params.keys())) {
    const values = params.getAll(key);
    search[key] = values.length > 1 ? values : values[0]!;
  }
  return search;
}

export function stringifySearch(search: Record<string, unknown>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(search)) {
    for (const entry of Array.isArray(value) ? value : [value]) {
      if (entry != null) params.append(key, String(entry));
    }
  }
  return params.size ? `?${params}` : "";
}
