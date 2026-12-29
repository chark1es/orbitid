import { initialAuthState } from "@orbitid/tanstack-start/server";
import { queryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { getInstanceStatus } from "./env";

const readShell = createServerFn().handler(async () => {
  const [status, initialState] = await Promise.all([getInstanceStatus(), initialAuthState()]);
  return { status, initialState };
});

export const shellQuery = queryOptions({
  queryKey: ["shell"],
  queryFn: () => readShell(),
});
