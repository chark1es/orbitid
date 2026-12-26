import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Button, OrbitMark, Skeleton } from "@orbitid/ui";
import { Loader2Icon, TriangleAlertIcon } from "lucide-react";
import {
  apiOrigin,
  currentUser,
  displayName,
  errorMessage,
  primaryIdentifier,
  signOut,
  toAuthError,
} from "./_shared/api";
import { AuthAppearanceScope, useAuthAppearance, useComponentElements } from "./_shared/appearance";
import { AuthCard } from "./_shared/auth-card";
import { FormError } from "./_shared/form-error";
import { isRecord } from "./_shared/guards";
import { useAuthRuntime, type TranslateFn } from "./_shared/w6";
import type { OAuthConsentProps } from "./_shared/types";
import type { TranslationKey } from "../../localization";

interface ConsentScope {
  scope: string;
  description: string | null;
}

interface ConsentInfo {
  application: { clientId: string; name: string; logoUrl: string | null };
  scopes: ConsentScope[];
}

const STANDARD_SCOPE_KEYS: Record<string, TranslationKey> = {
  openid: "oauthConsent.scope.openid",
  profile: "oauthConsent.scope.profile",
  organizations: "oauthConsent.scope.organizations",
  groups: "oauthConsent.scope.groups",
  email: "oauthConsent.scope.email",
  offline_access: "oauthConsent.scope.offline_access",
  phone: "oauthConsent.scope.phone",
  address: "oauthConsent.scope.address",
};

function readScopes(value: unknown): ConsentScope[] {
  if (!Array.isArray(value)) return [];
  const scopes: ConsentScope[] = [];
  for (const entry of value) {
    if (typeof entry === "string") {
      scopes.push({ scope: entry, description: null });
    } else if (isRecord(entry) && typeof entry.scope === "string") {
      scopes.push({
        scope: entry.scope,
        description: typeof entry.description === "string" ? entry.description : null,
      });
    }
  }
  return scopes;
}

function normalizeConsentInfo(payload: unknown): ConsentInfo {
  if (!isRecord(payload)) return { application: { clientId: "", name: "", logoUrl: null }, scopes: [] };
  const application = isRecord(payload.application) ? payload.application : isRecord(payload.client) ? payload.client : {};
  return {
    application: {
      clientId: typeof application.client_id === "string" ? application.client_id : "",
      name: typeof application.name === "string" ? application.name : "",
      logoUrl:
        typeof application.logo_url === "string"
          ? application.logo_url
          : typeof application.image_url === "string"
            ? application.image_url
            : null,
    },
    scopes: readScopes(payload.scopes),
  };
}

async function consentRequest<T>(
  origin: string,
  path: string,
  init?: RequestInit & { json?: unknown },
): Promise<T> {
  const { json, ...rest } = init ?? {};
  const headers = new Headers(rest.headers);
  let body = rest.body;
  if (json !== undefined) {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(json);
  }
  const response = await fetch(`${origin}${path}`, { credentials: "include", ...rest, headers, body });
  const text = await response.text();
  const payload: unknown = text ? JSON.parse(text) : null;
  if (!response.ok) throw toAuthError(payload);
  if (isRecord(payload) && "response" in payload) return payload.response as T;
  return payload as T;
}

function OAuthConsentInner(props: OAuthConsentProps) {
  const runtime = useAuthRuntime();
  const { orbit, environment, t, navigate } = runtime;
  const { ep } = useComponentElements();
  const query = useMemo(() => {
    if (typeof window === "undefined") return new URLSearchParams();
    return new URLSearchParams(window.location.search);
  }, []);
  // The server sends the visitor here with the original authorize request packed into `redirect_url`
  // (`/oauth/authorize?redirect_uri=…&state=…&code_challenge=…`); read the request's own parameters from it.
  const authorizeParams = useMemo(() => {
    const raw = query.get("redirect_url");
    if (!raw || typeof window === "undefined") return new URLSearchParams();
    try {
      return new URL(raw, window.location.origin).searchParams;
    } catch {
      return new URLSearchParams();
    }
  }, [query]);
  const param = (name: string) => query.get(name) ?? authorizeParams.get(name);
  const clientId = props.clientId ?? param("client_id") ?? "";
  const scope = props.scope ?? param("scope") ?? "openid profile email";
  const redirectUri = props.redirectUri ?? param("redirect_uri") ?? "";
  const state = props.state ?? param("state") ?? "";
  const origin = (props.frontendApiUrl ?? apiOrigin(orbit)).replace(/\/$/, "");
  const extraParams = useMemo(() => {
    const entries = { ...Object.fromEntries(authorizeParams.entries()), ...Object.fromEntries(query.entries()) };
    delete entries.client_id;
    delete entries.scope;
    delete entries.redirect_uri;
    delete entries.state;
    return entries;
  }, [query, authorizeParams]);

  const [info, setInfo] = useState<ConsentInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [switching, setSwitching] = useState(false);
  // The answer sent to a native app's own scheme (`myapp://callback?code=…`). The page stays open after the hand-off, and
  // the browser may refuse to open the app without a fresh click, so it is offered as a link to follow by hand.
  const [handoff, setHandoff] = useState<string | null>(null);
  const scopesHeadingId = useId();

  // Coming back to this page from the browser's cache (Back after the redirect) restores it mid-decision; let the
  // visitor decide again instead of facing buttons that stay disabled until a reload.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      setBusy(false);
      setSwitching(false);
      setHandoff(null);
    };
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, []);

  useEffect(() => {
    if (!clientId || !redirectUri) {
      setError(t("oauthConsent.invalidRequest"));
      return;
    }
    const controller = new AbortController();
    const params = new URLSearchParams({ ...extraParams, client_id: clientId, scope, redirect_uri: redirectUri });
    if (state) params.set("state", state);
    consentRequest<unknown>(origin, `/oauth/consent_info?${params.toString()}`, {
      signal: controller.signal,
    })
      .then((payload) => setInfo(normalizeConsentInfo(payload)))
      .catch((caught) => {
        if ((caught as Error)?.name === "AbortError") return;
        setError(t("oauthConsent.error"));
      });
    return () => controller.abort();
  }, [origin, clientId, scope, redirectUri, state, t, extraParams]);

  const decide = async (allow: boolean) => {
    setBusy(true);
    setError(null);
    setHandoff(null);
    // Set while the browser loads another page, so the buttons stay disabled until it does.
    let leaving = false;
    try {
      const payload = await consentRequest<unknown>(origin, "/oauth/consent", {
        method: "POST",
        json: {
          ...extraParams,
          client_id: clientId,
          scope,
          redirect_uri: redirectUri,
          state,
          // The server's field is `approve`; anything else is rejected with `form_param_missing`.
          approve: allow,
        },
      });
      if (isRecord(payload) && isRecord(payload.form_post)) {
        const { action, fields } = payload.form_post;
        if (action !== redirectUri || redirectKind(redirectUri) !== "web" || !isRecord(fields)) {
          setError(t("errors.unexpected"));
          return;
        }
        const form = document.createElement("form");
        form.method = "post";
        form.action = redirectUri;
        for (const name of ["code", "state", "iss", "error", "error_description"]) {
          const value = fields[name];
          if (typeof value !== "string") continue;
          const input = document.createElement("input");
          input.type = "hidden";
          input.name = name;
          input.value = value;
          form.appendChild(input);
        }
        document.body.appendChild(form);
        try {
          form.submit();
          leaving = true;
        } finally {
          form.remove();
        }
        return;
      }
      const redirect =
        isRecord(payload) && typeof payload.redirect_url === "string" ? payload.redirect_url : null;
      if (redirect) {
        // The answer goes to the application's registered redirect URI, which is always absolute: load it in full,
        // whatever its scheme. The SDK's router only follows http(s) (anything else was silently dropped, leaving the
        // buttons doing nothing), and a client-side route change would never reach a server-side callback.
        const kind = redirectKind(redirect);
        if (kind === "path") {
          navigate(redirect);
        } else if (kind && typeof window !== "undefined") {
          window.location.assign(redirect);
          if (kind === "app") setHandoff(redirect);
          else leaving = true;
        } else {
          setError(t("errors.unexpected"));
        }
        return;
      }
      if (allow) props.onAllow?.(null);
      else props.onDeny?.(null);
    } catch (caught) {
      // Show what the server said (expired session, unknown application) instead of a generic failure.
      setError(errorMessage(t, caught));
    } finally {
      if (!leaving) setBusy(false);
    }
  };

  // The name in the link only stands in while the server's answer loads; a failed lookup never keeps it on screen.
  const requestedName = !info && !error ? (param("client_name") ?? "") : "";
  const applicationName = info?.application.name || requestedName || environment.app.name;
  const scopes = info?.scopes ?? scope.split(/\s+/).filter(Boolean).map((value) => ({ scope: value, description: null }));
  // Kept while "Not you?" signs out and the page navigates, so the account row does not vanish mid-switch.
  const lastUser = useRef<ReturnType<typeof currentUser>>(null);
  const liveUser = runtime.user ?? currentUser(orbit);
  if (!switching) lastUser.current = liveUser;
  const user = lastUser.current;
  const userName = user ? displayName(user) : "";
  const userIdentifier = user ? primaryIdentifier(user) : "";

  // "Not you?": end this account's session, then start the request over with `prompt=select_account`, so
  // `/oauth/authorize` sends the browser to sign-in even when another account is still signed in here, and back
  // here as whoever signs in. The request is rebuilt on this instance's own origin from the parameters
  // `redirect_url` carried, so a crafted link can never use the sign-out to send someone elsewhere. The hint for the
  // account just turned down, and any `max_age`, are dropped.
  const switchAccount = async () => {
    setSwitching(true);
    setError(null);
    try {
      await signOut(runtime, runtime.session?.id ? { sessionId: runtime.session.id } : undefined);
    } catch (caught) {
      setError(errorMessage(t, caught));
      setSwitching(false);
      return;
    }
    const resume = authorizeParams.has("client_id") ? `${origin}/oauth/authorize?${restartParams(authorizeParams)}` : null;
    if (resume && typeof window !== "undefined") {
      window.location.assign(resume);
      return;
    }
    navigate(typeof orbit.buildSignInUrl === "function" ? orbit.buildSignInUrl() : "/sign-in");
  };

  const returnHost = redirectHost(redirectUri);
  const appLogo = info?.application.logoUrl ?? null;

  // Clerk-style header: the app is the title, and the line under it says what it wants and as whom.
  const subtitle = user ? (
    <>
      <Emphasized
        text={t("oauthConsent.subtitleAs", { instanceName: environment.app.name, identifier: "\u0000" })}
        value={userIdentifier || userName}
      />{" "}
      <Button
        type="button"
        variant="link"
        size="sm"
        className="h-auto px-0 py-0 align-baseline text-sm font-normal text-muted-foreground hover:text-foreground"
        disabled={busy || switching}
        onClick={() => void switchAccount()}
      >
        {switching ? <Loader2Icon className="size-3.5 animate-spin" aria-hidden="true" /> : null}
        {t("oauthConsent.switchAccount")}
      </Button>
    </>
  ) : (
    t("oauthConsent.subtitle", { instanceName: environment.app.name })
  );

  return (
    <div className="flex w-full items-center justify-center px-4 py-6">
      <AuthCard
        title={t("oauthConsent.title", { applicationName })}
        subtitle={
          <span role="group" aria-label={user ? t("oauthConsent.signedInAs", { identifier: userIdentifier || userName }) : undefined}>
            {subtitle}
          </span>
        }
        showLogo={!appLogo}
        eyebrow={appLogo ? <ConsentLogos applicationName={applicationName} logoUrl={appLogo} /> : undefined}
      >
        <FormError message={error} />
        <section aria-labelledby={scopesHeadingId} aria-busy={!info && !error ? true : undefined} className="flex flex-col gap-3">
          <h3 id={scopesHeadingId} className="text-sm font-medium">
            {t("oauthConsent.scopesTitle", { applicationName })}
          </h3>
          {info ? (
            <ul className="flex flex-col gap-2">
              {scopes.map((entry) => (
                <li key={entry.scope} className="flex items-baseline gap-2.5 text-sm leading-snug text-muted-foreground">
                  <span className="size-1 shrink-0 -translate-y-[0.1875rem] rounded-full bg-muted-foreground" aria-hidden="true" />
                  <span className="min-w-0 flex-1">{scopeLabel(t, entry)}</span>
                </li>
              ))}
            </ul>
          ) : !error ? (
            <div role="status" aria-label={t("oauthConsent.loading")} className="flex flex-col gap-2.5">
              {["w-1/2", "w-4/5", "w-2/3"].map((width) => (
                <Skeleton key={width} className={`h-3.5 ${width}`} />
              ))}
            </div>
          ) : null}
        </section>
        {/* What to check before deciding, and where the answer goes, read just before the buttons. */}
        <p className="flex items-start gap-2 text-xs leading-relaxed text-muted-foreground">
          <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0 text-caution" aria-hidden="true" />
          <span>
            {t("oauthConsent.notice", { applicationName })}
            {returnHost ? (
              <>
                {" "}
                <Emphasized text={t("oauthConsent.returnNotice", { host: "\u0000" })} value={returnHost} />
              </>
            ) : null}
          </span>
        </p>
        {handoff ? (
          // The request is answered: deciding again would only issue another code. Opening the app is what is left.
          <Button asChild {...ep("formButtonPrimary")}>
            <a href={handoff}>{t("oauthConsent.openApp")}</a>
          </Button>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            <Button
              type="button"
              variant="outline"
              disabled={busy || switching || !info}
              onClick={() => void decide(false)}
            >
              {t("oauthConsent.deny")}
            </Button>
            <Button
              type="button"
              disabled={busy || switching || !info}
              {...ep("formButtonPrimary")}
              onClick={() => void decide(true)}
            >
              {busy ? <Loader2Icon className="size-4 animate-spin" aria-hidden="true" /> : null}
              {t("oauthConsent.allow")}
            </Button>
          </div>
        )}
      </AuthCard>
    </div>
  );
}

/** The app's own logo beside this instance's, joined by a dotted rule; only drawn when the app has a real logo. */
function ConsentLogos({ applicationName, logoUrl }: { applicationName: string; logoUrl: string }) {
  const { environment } = useAuthRuntime();
  const layout = useAuthAppearance().layout ?? {};
  const instanceLogo = layout.logoImageUrl || environment.app.logoUrl;
  const showInstance = (layout.logoPlacement ?? "inside") !== "none";
  const tile = "flex size-11 items-center justify-center overflow-hidden rounded-xl border bg-card shadow-xs";
  return (
    <div className="flex items-center gap-3">
      <span className={tile}>
        <img src={logoUrl} alt={applicationName} className="size-full object-cover" />
      </span>
      {showInstance ? (
        <>
          <svg viewBox="0 0 16 2" fill="none" className="h-0.5 w-4 text-muted-foreground" aria-hidden="true">
            <path d="M1 1h14" stroke="currentColor" strokeDasharray="0.1 4" strokeLinecap="round" strokeWidth="2" />
          </svg>
          <span className={tile}>
            {instanceLogo ? (
              <img src={instanceLogo} alt={environment.app.name} className="size-7 object-contain" />
            ) : (
              <OrbitMark color="var(--primary)" className="size-7" title={environment.app.name} />
            )}
          </span>
        </>
      ) : null}
    </div>
  );
}

/** `text` with the `\u0000` placeholder replaced by `value` in the foreground color, for the detail that matters. */
function Emphasized({ text, value }: { text: string; value: string }) {
  const [before = "", after = ""] = text.split("\u0000");
  return (
    <>
      {before}
      <span className="font-medium whitespace-nowrap text-foreground">{value}</span>
      {after}
    </>
  );
}

/** Where the visitor lands after deciding, when it is a web address; an app's custom scheme has no host to name. */
function redirectHost(redirectUri: string): string | null {
  try {
    const url = new URL(redirectUri);
    return url.protocol === "https:" || url.protocol === "http:" ? url.host : null;
  } catch {
    return null;
  }
}

/** Schemes that run or read content in the browser instead of reaching an app; the server refuses them as redirect URIs. */
const UNSAFE_REDIRECT_SCHEMES = new Set(["javascript:", "data:", "vbscript:", "file:", "blob:", "about:"]);

/**
 * How to follow the server's answer: a path on this site (`path`), a web page (`web`), or a native app's own scheme such
 * as `myapp://callback` (`app`, RFC 8252 §7.1). `null` for anything that must not be followed.
 */
function redirectKind(redirect: string): "path" | "web" | "app" | null {
  // The URL parser trims leading spaces and control characters (` javascript:` runs as `javascript:`), and a backslash
  // reads as `/` in a web URL (`/\host` leaves this site). The server percent-encodes the ones it adds.
  if (/[\u0000-\u0020\u007f\\]/.test(redirect)) return null;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(redirect)) return redirect.startsWith("//") ? null : "path";
  let url: URL;
  try {
    url = new URL(redirect);
  } catch {
    return null;
  }
  if (url.protocol === "http:" || url.protocol === "https:") return url.username || url.password ? null : "web";
  return UNSAFE_REDIRECT_SCHEMES.has(url.protocol) ? null : "app";
}

/** The authorize request to restart after "Not you?": ask for an account again, without the turned-down hint. */
function restartParams(original: URLSearchParams): string {
  const params = new URLSearchParams(original);
  params.delete("login_hint");
  params.delete("max_age");
  const prompts = (params.get("prompt") ?? "").split(/\s+/).filter((value) => value && value !== "none");
  if (!prompts.includes("select_account")) prompts.push("select_account");
  params.set("prompt", prompts.join(" "));
  return params.toString();
}

/**
 * One line per permission: the localized wording for a standard scope, else what the server says the scope is for
 * (an operator's custom scope), else its name.
 */
function scopeLabel(t: TranslateFn, entry: ConsentScope): string {
  const key = STANDARD_SCOPE_KEYS[entry.scope];
  if (key) return t(key);
  return entry.description || t("oauthConsent.scope.default", { scope: entry.scope });
}

export function OAuthConsent(props: OAuthConsentProps) {
  return (
    <AuthAppearanceScope appearance={props.appearance}>
      <OAuthConsentInner {...props} />
    </AuthAppearanceScope>
  );
}
