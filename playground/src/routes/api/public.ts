import { createFileRoute } from "@tanstack/react-router";
import { apiMethods } from "@/lib/api-methods.server";
const HEADERS = { "Cache-Control": "no-store", "x-demo-check": "none" };

async function GET() {
  return Response.json(
    {
      endpoint: "public",
      ok: true,
      at: new Date().toISOString(),
      detail: "This handler never calls auth(). It answers with and without a token.",
    },
    { headers: HEADERS },
  );
}

export const Route = createFileRoute("/api/public")({
  server: {
    handlers: {
      GET,
      ...apiMethods("GET"),
    },
  },
});
