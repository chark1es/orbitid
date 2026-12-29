import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/me")({
  server: {
    handlers: {
      GET: async ({ context, request }) => {
        if (new URL(request.url).searchParams.has("admin")) await context.auth.protect({ role: "org:admin" });
        return Response.json({ userId: context.auth.userId }, {
          headers: { "cache-control": "public, max-age=180" },
        });
      },
    },
  },
});
