import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/me")({
  server: {
    handlers: {
      GET: ({ context }) => Response.json({ userId: context.auth.userId }, {
        headers: { "cache-control": "public, max-age=180" },
      }),
    },
  },
});
