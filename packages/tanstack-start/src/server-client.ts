import { getRequest } from "@tanstack/react-start/server";
import { auth } from "./server-auth";
import { clientFor } from "./backend-client";
import { requestEnv } from "./request-state";

async function fetchUser(request: Request) {
  const { userId } = await auth();
  if (!userId) return null;
  return clientFor(requestEnv(request)).users.getUser(userId);
}

// React's component cache does not cover Start loaders and server functions.
const users = new WeakMap<Request, ReturnType<typeof fetchUser>>();

export function currentUser() {
  const request = getRequest();
  const cached = users.get(request);
  if (cached) return cached;
  const pending = fetchUser(request);
  users.set(request, pending);
  return pending;
}
