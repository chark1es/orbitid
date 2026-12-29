import { beforeEach, describe, expect, it, vi } from "vitest";
import { getTestKeys, signTestToken } from "./helpers";

const { getToken } = vi.hoisted(() => ({
  getToken: vi.fn(),
}));

vi.mock("@orbitid/backend", () => ({
  createOrbitIdClient: () => ({
    users: { getUser: vi.fn() },
    sessions: { getToken },
  }),
}));

import { inRequest } from "./start";

function request(token?: string) {
  const headers = new Headers();
  if (token) headers.set("cookie", `__session=${token}`);
  return new Request("https://app.test/", { headers });
}

import { auth } from "../src/server-auth";

beforeEach(async () => {
  process.env.ORBITID_JWT_KEY = (await getTestKeys()).publicKeyPem;
  getToken.mockReset();
  process.env.ORBITID_SECRET_KEY = "sk_test_secret";
});

describe("auth().getToken()", () => {
  it("returns the __session token by default", async () => {
    const token = await signTestToken({ sid: "sess_1" });
    const session = await inRequest(request(token), auth);
    await expect(session.getToken()).resolves.toBe(token);
    expect(getToken).not.toHaveBeenCalled();
  });

  it("mints custom JWT templates through the Backend API, proving possession of the session", async () => {
    const token = await signTestToken({ sid: "sess_42" });
    getToken.mockResolvedValue({ jwt: "template-token" });

    const session = await inRequest(request(token), auth);
    await expect(session.getToken({ template: "hasura" })).resolves.toBe("template-token");
    // The verified session token is forwarded: the server refuses to mint from a secret key alone.
    expect(getToken).toHaveBeenCalledWith("sess_42", { template: "hasura", sessionToken: token });
  });

  it("returns null for templates when signed out", async () => {
    const session = await inRequest(request(), auth);
    await expect(session.getToken({ template: "hasura" })).resolves.toBeNull();
    expect(getToken).not.toHaveBeenCalled();
  });
});
