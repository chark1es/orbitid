import { describe, expect, it } from "vitest";
import { sessionFilters, tableValues, userFilters } from "./table-search";
import { detailSearch, parseSearch, publicSearch, sessionsSearch, stringifySearch, usersSearch } from "./search";

describe("dashboard search strings", () => {
  it.each(["123", "true", "null", "false", "001", "[1]", '{"key":5}'])("preserves %s as text", (query) => {
    const url = "?" + new URLSearchParams({ query, user: "null" });
    expect(parseSearch(url)).toEqual({ query, user: "null" });
    expect(stringifySearch({ query, user: "null" })).toBe(url);
  });

  it("preserves repeated keys, unknown SDK fields, and an encoded callback", () => {
    const url = "?scope=user&redirect_url=%2Foauth%2Fauthorize%3Fa%3D1%26b%3D2&scope=org&sdk=1";
    const parsed = parseSearch(url);
    expect(stringifySearch(parsed)).toBe(url);
    const search = publicSearch.parse(parsed);
    expect(search).toEqual({ scope: ["user", "org"], redirect_url: "/oauth/authorize?a=1&b=2", sdk: "1" });
    expect(publicSearch.parse(parseSearch(stringifySearch(search)))).toEqual(search);
    expect(stringifySearch({ ...parsed, sdk: "2" })).toContain("sdk=2");
    expect(stringifySearch({ scope: ["a b", "c+d"], empty: "", unused: undefined })).toBe("?scope=a+b&scope=c%2Bd&empty=");
  });

  it("applies paging defaults and the first filter value to a validated search", () => {
    const search = usersSearch.parse(parseSearch("?page=-5&limit=105&query=123&locked=true&locked=false&sdk=1"));
    expect(tableValues(new URLSearchParams(stringifySearch(search)), { filterKeys: userFilters })).toMatchObject({
      page: 1, limit: 20, query: "123", orderBy: "-created_at", filters: { locked: "true" },
    });
    const sessions = sessionsSearch.parse(parseSearch("?page=3.5&limit=50&user_id=null&status=active"));
    expect(tableValues(new URLSearchParams(stringifySearch(sessions)), { filterKeys: sessionFilters })).toEqual({
      page: 3, limit: 50, query: "", orderBy: "-created_at", filters: { user_id: "null", status: "active" },
    });
    expect(detailSearch.parse({ tab: {} }).tab).toBeUndefined();
  });
});
