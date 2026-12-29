import { createRootRoute, HeadContent, Outlet, Scripts } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { initialAuthState } from "@orbitid/tanstack-start/server";
import { OrbitIDProvider, useAuth } from "@orbitid/tanstack-start";
const loadAuth = createServerFn().handler(() => initialAuthState());
export const Route = createRootRoute({ loader: () => loadAuth(), component: Root });
function Viewer() {
  const { userId } = useAuth();
  return <p>{userId ?? "guest"}</p>;
}
function Root() {
  const initialState = Route.useLoaderData();
  return <html><head><HeadContent/></head><body><OrbitIDProvider initialState={initialState}><Viewer/><Outlet/></OrbitIDProvider><Scripts/></body></html>;
}
