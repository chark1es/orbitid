import { createFileRoute } from "@tanstack/react-router";
import { apiMethods } from "@/lib/api-methods.server";
import { auth } from "@orbitid/tanstack-start/server";

const REQUIRED_PERMISSION = "org:sys_memberships:manage";
const HEADERS = { "Cache-Control": "no-store", "x-demo-requires": REQUIRED_PERMISSION };

async function GET() {
  const session = await auth();
  if (!session.isAuthenticated) {
    return Response.json(
      {
        endpoint: "admin",
        error: "unauthorized",
        detail: "No session. Sign in, then send the session JWT as a bearer token.",
      },
      { status: 401, headers: HEADERS },
    );
  }

  if (!session.has({ permission: REQUIRED_PERMISSION })) {
    return Response.json(
      {
        endpoint: "admin",
        error: "forbidden",
        requiredPermission: REQUIRED_PERMISSION,
        orgId: session.orgId,
        orgRole: session.orgRole,
        orgPermissions: session.orgPermissions,
        detail: "The session is valid but its active organization membership does not carry the permission.",
      },
      { status: 403, headers: HEADERS },
    );
  }

  return Response.json(
    {
      endpoint: "admin",
      allowed: true,
      requiredPermission: REQUIRED_PERMISSION,
      userId: session.userId,
      orgId: session.orgId,
      orgRole: session.orgRole,
    },
    { headers: HEADERS },
  );
}

export const Route = createFileRoute("/api/admin")({
  server: {
    handlers: {
      GET,
      ...apiMethods("GET"),
    },
  },
});
