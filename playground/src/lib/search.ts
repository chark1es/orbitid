// The router rebuilds a page's address from its parsed search. Remember the original text, so a return URL keeps the
// order of its parameters. A symbol cannot collide with a parameter, and it survives the router's copies.
const original = Symbol("originalSearch");
type Source = { [original]?: { raw: string; encoded: string } };
type Search = Record<string, string | string[]> & Source;

/** Values stay plain strings, and a repeated key keeps all of them. */
export function parseSearch(input: string): Search {
  const search: Search = Object.create(null);
  const params = new URLSearchParams(input);
  for (const key of new Set(params.keys())) {
    const values = params.getAll(key);
    search[key] = values.length > 1 ? values : values[0]!;
  }
  const raw = input && !input.startsWith("?") ? `?${input}` : input;
  const encoded = encode(search);
  if (encoded !== raw) search[original] = { raw, encoded };
  return search;
}

export function stringifySearch(search: Record<string, unknown> & Source): string {
  const encoded = encode(search);
  const source = search[original];
  return source?.encoded === encoded ? source.raw : encoded;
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
