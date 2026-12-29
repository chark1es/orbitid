import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { getInstanceStatus } from "@/lib/env";
import { ConnectionPanel } from "./connection-panel";

afterEach(() => {
  vi.unstubAllEnvs();
});

it("shows the environment rename on Setup without exposing the old value", async () => {
  vi.stubEnv("VITE_ORBITID_PUBLISHABLE_KEY", undefined);
  vi.stubEnv("NEXT_PUBLIC_ORBITID_PUBLISHABLE_KEY", "old-placeholder-only");
  const status = await getInstanceStatus();
  expect(status.publishableKey).toBeNull();
  expect(JSON.stringify(status)).not.toContain("old-placeholder-only");
  const html = renderToStaticMarkup(<ConnectionPanel status={status} />);
  expect(html).toContain("Rename NEXT_PUBLIC_ORBITID_PUBLISHABLE_KEY to VITE_ORBITID_PUBLISHABLE_KEY");
  expect(html).not.toContain("old-placeholder-only");
});
