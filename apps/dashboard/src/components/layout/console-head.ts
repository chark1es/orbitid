import { ROUTE_LABELS, SETTINGS_LABELS } from "./nav";

function titleFor(pathname: string): string {
  const segments = pathname.split("/").filter(Boolean);
  const [root, second] = segments;
  if (!root) return "Overview";
  if (root === "users" && second) return "User";
  if (root === "organizations" && second) return "Organization";
  if (root === "settings" && second) return SETTINGS_LABELS[second] ?? ROUTE_LABELS[second] ?? "Configure";
  return ROUTE_LABELS[root] ?? "Overview";
}

export function consoleHead({ match }: { match: { pathname: string } }) {
  return { meta: [{ title: `${titleFor(match.pathname)} · OrbitID` }] };
}
