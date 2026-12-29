import { afterEach, expect, it, vi } from "vitest";
import { refreshSession } from "./refresh-session";

const orbit = vi.hoisted(() => ({
  loaded: false,
  session: null as null | { getToken: (options: object) => Promise<string> },
  load: async () => {},
}));

vi.mock("@orbitid/tanstack-start", async (original) => ({
  ...(await original<typeof import("@orbitid/tanstack-start")>()),
  getPublicEnv: () => ({ publishableKey: "pk_test_demo" }),
  getOrbitIDInstance: () => orbit,
}));

afterEach(() => {
  orbit.session = null;
});

it("waits for the browser SDK to load before deciding whether a session is live", async () => {
  const getToken = vi.fn(async () => "token");
  let finish!: () => void;
  orbit.load = () => new Promise((resolve) => {
    finish = () => {
      orbit.session = { getToken };
      resolve();
    };
  });
  const refreshed = refreshSession();
  finish();
  expect(await refreshed).toBe(true);
  expect(getToken).toHaveBeenCalledWith({ skipCache: true });
});

it("reports a session that ended or cannot be renewed", async () => {
  orbit.load = async () => {};
  expect(await refreshSession()).toBe(false);
  orbit.session = { getToken: async () => { throw new Error("offline"); } };
  expect(await refreshSession()).toBe(false);
});
