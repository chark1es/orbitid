import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import app from "./dist/server/server.js";

const origin = "https://app.test";
const { privateKey, publicKey } = await generateKeyPair("RS256");
const jwk = { ...await exportJWK(publicKey), kid: "fixture", alg: "RS256", use: "sig" };
const token = await new SignJWT({ sid: "sess_test", azp: origin })
  .setProtectedHeader({ alg: "RS256", kid: jwk.kid })
  .setSubject("user_demo")
  .setIssuer("https://auth.test")
  .setIssuedAt()
  .setExpirationTime("60s")
  .sign(privateKey);

const api = createServer((request, response) => {
  const url = new URL(request.url, "http://localhost");
  if (url.pathname === "/.well-known/jwks.json") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ keys: [jwk] }));
  } else if (url.pathname === "/v1/client/handshake") {
    const target = new URL(url.searchParams.get("redirect_url"));
    target.searchParams.set("__orbit_handshake", token);
    response.writeHead(302, { location: target.href });
    response.end();
  } else {
    response.writeHead(404).end();
  }
});

function send(path, headers = {}) {
  return app.fetch(new Request(new URL(path, origin), { headers }));
}

function document(path, cookie = "") {
  return send(path, { cookie, accept: "text/html", "sec-fetch-mode": "navigate" });
}

api.listen(0, "127.0.0.1");
await once(api, "listening");
try {
  const base = `http://127.0.0.1:${api.address().port}`;
  process.env.VITE_ORBITID_API_URL = base;
  process.env.ORBITID_AUTHORIZED_PARTIES = origin;
  const signedOut = await document("/private");
  assert.equal(signedOut.status, 307);
  assert.equal(signedOut.headers.get("cache-control"), "no-store");
  const login = new URL(signedOut.headers.get("location"));
  assert.equal(login.pathname, "/fixture-login");
  assert.equal(login.searchParams.get("redirect_url"), `${origin}/private`);

  // Every spelling the router opens as /private has to meet the guard.
  for (const path of ["/PRIVATE", "/private/", "/%70rivate", "/%50RIVATE", "/priv%61te?tab=1"]) {
    const response = await document(path);
    assert.equal(response.status, 307, path);
    assert.equal(new URL(response.headers.get("location"), origin).pathname, "/fixture-login", path);
  }

  const start = await document("/private?tab=1", "__client_uat=1");
  assert.equal(start.status, 307);
  const location = new URL(start.headers.get("location"));
  assert.equal(location.origin, base);
  assert.equal(location.pathname, "/v1/client/handshake");
  const [pending] = start.headers.getSetCookie();
  assert.match(pending, /^__orbit_handshake_pending=1;.*HttpOnly/);
  const handshake = await fetch(location, { redirect: "manual" });
  assert.equal(handshake.status, 302);
  const returned = await document(handshake.headers.get("location"), pending.split(";")[0]);
  assert.equal(returned.status, 307);
  assert.equal(returned.headers.get("location"), `${origin}/private?tab=1`);
  assert.equal(returned.headers.get("referrer-policy"), "no-referrer");
  const cookies = returned.headers.getSetCookie();
  assert.equal(cookies.length, 4);
  const session = cookies.find((line) => line.startsWith("__session="));
  assert.equal(session.split(";")[0], `__session=${token}`);
  assert.match(session, /SameSite=Lax.*Max-Age=34560000.*Secure/);
  assert.ok(cookies.some((line) => /^__client_uat=\d+;/.test(line)));
  const cookie = session.split(";")[0];
  const page = await document(returned.headers.get("location"), cookie);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("cache-control"), "no-store");
  const html = await page.text();
  assert.match(html, /<p>user_demo<\/p>/);
  assert.match(html, /<p>Private<\/p>/);
  assert.ok(!html.includes(token));

  const me = await send("/me", { cookie });
  assert.equal(me.headers.get("cache-control"), "no-store");
  assert.deepEqual(await me.json(), { userId: "user_demo" });
  const denied = await send("/me?admin=1", { cookie });
  assert.equal(denied.status, 404);
  assert.equal(denied.headers.get("cache-control"), "no-store");

  const home = await document("/");
  const guest = await home.text();
  assert.match(guest, /<p>guest<\/p>/);
  const rpc = guest.match(/href="(\/_serverFn\/[^"]+)"/)[1];
  const headers = { "x-tsr-serverFn": "true", origin };
  assert.equal((await send(rpc, { ...headers, origin: "https://other.test" })).status, 403);
  const rejected = await send(rpc, { ...headers, cookie: "__client_uat=1", accept: "text/html" });
  assert.equal(rejected.headers.get("cache-control"), "no-store");
  assert.equal(rejected.headers.get("location"), null);
  assert.equal(rejected.headers.get("set-cookie"), null);
  const redirect = await rejected.json();
  assert.equal(redirect.isSerializedRedirect, true);
  assert.equal(redirect.href, "/fixture-login?redirect_url=%2F");
  assert.match(await (await send(rpc, { ...headers, cookie })).text(), /user_demo/);
} finally {
  api.close();
  await once(api, "close");
}
