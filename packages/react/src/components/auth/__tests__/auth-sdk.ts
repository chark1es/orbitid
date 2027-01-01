import { onTestFinished, vi } from "vitest";
import { OrbitID } from "@orbitid/js";
import { makeJwt, PK, type FakeInstance } from "../../../__tests__/helpers";

export const origin = "https://auth.example.com";
export const accept = `${origin}/v1/client/organization_invitations/accept?ticket=inv&signed_in=1`;
export const session = { id: "sess_1", status: "active" };
export const empty = { object: "client", id: "client_1", sessions: [] };
export const active = { ...empty, sessions: [session], last_active_session_id: session.id };

export async function loadSdk(
  client: () => object,
  attempt?: (path: string, body: object) => Response,
  environment: object = {},
  { publishableKey = PK, ...options }: { publishableKey?: string; frontendApi?: string; proxyUrl?: string } = { frontendApi: origin },
) {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname.replace(/^\/__orbit\//, "/");
    if (attempt && (path.startsWith("/v1/client/sign_ins") || path.startsWith("/v1/client/sign_ups"))) {
      return attempt(path, init?.body ? JSON.parse(String(init.body)) : {});
    }
    if (path === "/v1/client/me/totp") return Response.json({ response: { qr_code: "data:image/png;base64,AAAA" } });
    if (path === "/v1/client/me/totp/attempt_verification") return Response.json({ response: { verified: true } });
    if (path === "/v1/client") return Response.json({ response: client() });
    if (path === "/v1/client/environment") return Response.json({ response: environment });
    if (path === "/v1/client/sessions/sess_1/tokens") {
      return Response.json({ response: { jwt: makeJwt({ sid: session.id, iss: origin, exp: Date.now() / 1000 + 300 }) } });
    }
    if (path === "/v1/client/sessions/sess_1/touch") return Response.json({ response: session, client: active });
    if (path === "/v1/client/sign_ups/sua_1" || path === "/v1/client/sign_ins/sia_1") {
      const response = { id: path.split("/").at(-1), status: "complete", created_session_id: session.id };
      return Response.json({ response, client: response.id === "sia_1" ? active : empty });
    }
    return new Response(null, { status: 404 });
  });
  const sdk = new OrbitID(publishableKey, { ...options, issuer: origin });
  onTestFinished(() => sdk.dispose());
  const navigate = vi.spyOn(sdk, "navigate").mockImplementation(() => {});
  await sdk.load();
  return { sdk, navigate, instance: sdk as unknown as FakeInstance };
}
