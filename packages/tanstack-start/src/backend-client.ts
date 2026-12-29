import { createOrbitIdClient, type OrbitIdClient } from "@orbitid/backend";
import { getServerEnv, type ResolvedServerEnv } from "./env";

const clients = new Map<string, OrbitIdClient>();

/** A server-side backend client keyed by API URL and secret. */
export function orbitIdClient(): OrbitIdClient {
  return clientFor(getServerEnv());
}

export function clientFor({ secretKey, apiUrl }: ResolvedServerEnv): OrbitIdClient {
  if (!secretKey) {
    throw new Error("@orbitid/tanstack-start: ORBITID_SECRET_KEY is required for `orbitIdClient()` / `currentUser()`");
  }
  const key = `${apiUrl}\u0000${secretKey}`;
  const existing = clients.get(key);
  if (existing) return existing;
  const client = createOrbitIdClient({ secretKey, apiUrl });
  clients.set(key, client);
  return client;
}
