import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTestKeys, signTestToken } from "./helpers";

const { getUser, createOrbitIdClient } = vi.hoisted(() => ({
  getUser: vi.fn(),
  createOrbitIdClient: vi.fn(),
}));

vi.mock("@orbitid/backend", () => ({
  createOrbitIdClient: (...args: unknown[]) => {
    createOrbitIdClient(...args);
    return { users: { getUser } };
  },
}));

import { inRequest } from "./start";

function request(token?: string) {
  const headers = new Headers();
  if (token) headers.set("cookie", `__session=${token}`);
  return new Request("https://app.test/", { headers });
}

import { currentUser } from "../src/server-client";
import { orbitIdClient } from "../src/backend-client";

beforeEach(async () => {
  process.env.ORBITID_JWT_KEY = (await getTestKeys()).publicKeyPem;
  getUser.mockReset();
  createOrbitIdClient.mockReset();
  process.env.ORBITID_SECRET_KEY = "sk_test_secret";
  process.env.VITE_ORBITID_API_URL = "http://localhost:4000";
});

afterEach(() => {
  delete process.env.ORBITID_SECRET_KEY;
  delete process.env.VITE_ORBITID_API_URL;
});

describe("currentUser()", () => {
  it("fetches the signed-in user from the Backend API", async () => {
    const token = await signTestToken({ sub: "user_1" });
    const user = { id: "user_1", firstName: "Ada", primaryEmailAddressId: "idn_1" };
    getUser.mockResolvedValue(user);

    await expect(inRequest(request(token), async () => Promise.all([currentUser(), currentUser()]))).resolves.toEqual([user, user]);
    expect(getUser).toHaveBeenCalledTimes(1);
    expect(getUser).toHaveBeenCalledWith("user_1");
    expect(createOrbitIdClient).toHaveBeenCalledWith({
      secretKey: "sk_test_secret",
      apiUrl: "http://localhost:4000",
    });
  });

  it("returns null without querying the Backend API when signed out", async () => {
    await expect(inRequest(request(), currentUser)).resolves.toBeNull();
    expect(getUser).not.toHaveBeenCalled();
  });

  it("passes Backend API errors through", async () => {
    const token = await signTestToken();
    getUser.mockRejectedValue(new Error("user_not_found"));
    await expect(inRequest(request(token), currentUser)).rejects.toThrow("user_not_found");
  });
});

describe("orbitIdClient()", () => {
  it("is a singleton per API URL + secret key", () => {
    const first = orbitIdClient();
    const second = orbitIdClient();
    expect(first).toBe(second);
  });

  it("throws a clear error without a secret key", () => {
    delete process.env.ORBITID_SECRET_KEY;
    expect(() => orbitIdClient()).toThrow(/ORBITID_SECRET_KEY/);
  });
});
