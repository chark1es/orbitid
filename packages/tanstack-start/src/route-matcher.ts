export interface RouteMatcherRequest {
  url: string;
  pathname?: string;
}

export type RouteMatcher = (req: RouteMatcherRequest) => boolean;
export type RouteMatcherPattern = string | RegExp;
export type RouteMatcherParam = RouteMatcherPattern | RouteMatcher | Array<RouteMatcherPattern | RouteMatcher>;

/** Decode a path the way Start's router does before matching. What it leaves encoded stays encoded here too. */
function decodePath(path: string): string {
  const decode = (text: string) => {
    try {
      return decodeURI(text);
    } catch {
      return text;
    }
  };
  return path.replace(/(?:%[0-9a-f]{2})+/gi, (run) =>
    run.split(/(%25|%5C)/i).map((part, index) => {
      if (index % 2) return part;
      const whole = decode(part);
      const decoded = whole === part ? part.replace(/%../g, decode) : whole;
      // eslint-disable-next-line no-control-regex
      return decoded.replace(/[\x00-\x1f\x7f"<>`{}]/g, encodeURIComponent);
    }).join(""));
}

/** `/Admin/`, `/admin` and `/%61dmin` open the same page, so patterns see one spelling. */
function canonicalPath(path: string): string {
  return decodePath(path).replace(/(?<=.)\/+$/, "");
}

/**
 * Compile a path pattern into a RegExp. Case is ignored, as in Start's router by default.
 *
 * Supported syntax:
 * - `:param`          → one path segment           (`/api/:id`)
 * - `:param*`, `:param+` → rest of the path        (`/api/:path*`)
 * - `*`               → within one segment        (`/files/*.png`)
 * - `**`              → anything                   (`/admin/**`)
 * - `(.*)`            → inline regex group         (`/dashboard(.*)`)
 */
export function compileRoutePattern(pattern: string): RegExp {
  let source = "";
  let i = 0;
  while (i < pattern.length) {
    const char = pattern[i]!;
    if (char === "/" && pattern[i + 1] === ":") {
      let end = i + 2;
      while (end < pattern.length && /[A-Za-z0-9_]/.test(pattern[end]!)) end += 1;
      const modifier = pattern[end];
      if (modifier === "*") {
        source += "(?:/.*)?";
        i = end + 1;
        continue;
      }
      if (modifier === "+") {
        source += "/.+";
        i = end + 1;
        continue;
      }
    }
    if (char === ":") {
      let end = i + 1;
      while (end < pattern.length && /[A-Za-z0-9_]/.test(pattern[end]!)) end += 1;
      if (end === i + 1) {
        source += ":";
        i += 1;
        continue;
      }
      const modifier = pattern[end];
      if (modifier === "*") {
        source += ".*";
        i = end + 1;
      } else if (modifier === "+") {
        source += ".+";
        i = end + 1;
      } else {
        source += "[^/]+";
        i = end;
      }
      continue;
    }
    if (char === "*") {
      if (pattern[i + 1] === "*") {
        source += ".*";
        i += 2;
      } else {
        source += "[^/]*";
        i += 1;
      }
      continue;
    }
    if (char === "(" || char === ")" || char === "?" || char === "|") {
      source += char;
      i += 1;
      continue;
    }
    if (char === "." && pattern[i + 1] === "*") {
      source += ".*";
      i += 2;
      continue;
    }
    if (char === ".") {
      source += "\\.";
      i += 1;
      continue;
    }
    if (char === "/" || /[A-Za-z0-9_\-~%]/.test(char)) {
      source += char;
      i += 1;
      continue;
    }
    source += `\\${char}`;
    i += 1;
  }
  return new RegExp(`^${source}$`, "is");
}

function pathnameOf(req: RouteMatcherRequest): string {
  if (req.pathname) return canonicalPath(req.pathname);
  try {
    return canonicalPath(new URL(req.url).pathname);
  } catch {
    return canonicalPath(req.url);
  }
}

/**
 * Create a matcher for middleware route protection. Strings and regular expressions are tested against the decoded
 * path without a trailing slash. Strings also ignore case. A regular expression keeps its own flags.
 *
 * ```ts
 * const isProtectedRoute = createRouteMatcher(['/dashboard(.*)', '/api/:path*']);
 * const isAdminRoute = createRouteMatcher([/^\/admin(\/|$)/]);
 * ```
 */
export function createRouteMatcher(patterns: RouteMatcherParam): RouteMatcher {
  const list = Array.isArray(patterns) ? patterns : [patterns];
  const compiled = list.map((pattern) => {
    if (typeof pattern === "function") return pattern;
    if (pattern instanceof RegExp) {
      // `RegExp.prototype.test` advances `lastIndex` on a global/sticky regex, so a caller-supplied
      // `/^\/admin(\/|$)/g` would answer true/false alternately for the same path and skip protection
      // on every other request. Match without state.
      const source = pattern.source;
      const flags = pattern.flags.replace(/[gy]/g, "");
      const regex = new RegExp(source, flags);
      return (req: RouteMatcherRequest) => regex.test(pathnameOf(req));
    }
    const regex = compileRoutePattern(canonicalPath(pattern));
    return (req: RouteMatcherRequest) => regex.test(pathnameOf(req));
  });

  return (req: RouteMatcherRequest) => compiled.some((match) => match(req));
}
