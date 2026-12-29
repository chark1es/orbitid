import { createFileRoute } from "@tanstack/react-router";
import { consoleHead } from "../components/layout/console-head";

export const Route = createFileRoute("/_console/$")({
  head: consoleHead,
  component: () => (
    <div className="flex flex-col items-center gap-2 py-24 text-center">
      <p className="text-sm font-medium">Page not found</p>
      <p className="text-sm text-muted-foreground">That route does not exist in the dashboard.</p>
    </div>
  ),
});
