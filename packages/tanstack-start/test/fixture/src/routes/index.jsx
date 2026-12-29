import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { auth } from "@orbitid/tanstack-start/server";
const secure = createServerFn().handler(async () => {
  const session = await (await auth()).protect({returnBackUrl: "/"});
  return session.userId;
});
export const Route = createFileRoute("/")({ component: () => <a href={secure.url}>RPC</a> });
