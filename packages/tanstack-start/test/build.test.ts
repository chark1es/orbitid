import { execFile } from "node:child_process";
import { cp, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { encodePublishableKey } from "@orbitid/shared";

const run = promisify(execFile);

it("builds a Start app, checks its browser bundle and exercises its production fetch handler", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "orbitid-start-"));
  try {
    await cp(fileURLToPath(new URL("./fixture", import.meta.url)), cwd, { recursive: true });
    await writeFile(join(cwd, "package.json"), JSON.stringify({ type: "module" }));
    const modules = fileURLToPath(new URL("../../../node_modules", import.meta.url));
    await symlink(modules, join(cwd, "node_modules"), "junction");
    const key = encodePublishableKey("https://auth.test");
    const env = {
      NODE_ENV: "production",
      VITE_ORBITID_PUBLISHABLE_KEY: key,
      VITE_ORBITID_SIGN_IN_URL: "/fixture-login",
      VITE_ORBITID_SIGN_UP_URL: "/fixture-register",
      VITE_ORBITID_AFTER_SIGN_IN_URL: "/fixture-home",
      VITE_ORBITID_AFTER_SIGN_UP_URL: "/fixture-welcome",
      VITE_ORBITID_API_URL: "https://public-fixture.test",
      ORBITID_SECRET_KEY: "sk_test_server_canary",
      ORBITID_JWT_KEY: "jwt_server_canary",
      ORBITID_WEBHOOK_SECRET: "whsec_server_canary",
      ORBITID_API_URL: "https://server-canary.test",
      ORBITID_AUTHORIZED_PARTIES: "https://server-party.test",
    };
    await run(process.execPath, [join(modules, "vite/bin/vite.js"), "build"], { cwd, env });
    const assets = join(cwd, "dist/client/assets");
    const js = (await readdir(assets)).filter((name) => name.endsWith(".js"));
    const bundle = (await Promise.all(js.map((name) => readFile(join(assets, name), "utf8")))).join("");
    for (const [name, value] of Object.entries(env)) {
      if (name.startsWith("VITE_ORBITID_")) expect(bundle.includes(value), name).toBe(true);
      if (name.startsWith("ORBITID_")) {
        expect(new RegExp(`\\b${name}\\b`).test(bundle), name).toBe(false);
        expect(bundle.includes(value), name).toBe(false);
      }
    }
    for (const serverCode of ["__orbit_handshake_pending", "JWKSNoMatchingKey", "WebhookVerificationError"]) {
      expect(bundle.includes(serverCode)).toBe(false);
    }

    // Run outside Vitest's module graph, with only the Vite-inlined public key and URLs.
    await run(process.execPath, ["exercise.mjs"], { cwd, env: { NODE_ENV: "production" } });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}, 90_000);
