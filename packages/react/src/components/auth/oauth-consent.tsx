import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Avatar, AvatarFallback, AvatarImage, Button, OrbitMark, Skeleton } from "@orbitid/ui";
import {
  ArrowLeftRightIcon,
  Building2Icon,
  IdCardIcon,
  KeyRoundIcon,
  Loader2Icon,
  MailIcon,
  MapPinIcon,
  PhoneIcon,
  RefreshCwIcon,
  UserRoundIcon,
  UsersRoundIcon,
  type LucideIcon,
} from "lucide-react";
import {
  apiOrigin,
  currentUser,
  displayName,
  errorMessage,
  initials,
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
  const scopesHeadingId = useId();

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
      const redirect =
        isRecord(payload) && typeof payload.redirect_url === "string" ? payload.redirect_url : null;
      if (redirect) {
        if (/^https?:/i.test(redirect) && typeof window !== "undefined" && !redirect.startsWith(window.location.origin)) {
          window.location.assign(redirect);
        } else {
          navigate(redirect);
        }
        return;
      }
      if (allow) props.onAllow?.(null);
      else props.onDeny?.(null);
      if (!allow && redirectUri) {
        const target = new URL(redirectUri, window.location.origin);
        target.searchParams.set("error", "access_denied");
        if (state) target.searchParams.set("state", state);
        window.location.assign(target.toString());
      }
    } catch (caught) {
      // Show what the server said (expired session, unknown application) instead of a generic failure.
      setError(errorMessage(t, caught));
    } finally {
      setBusy(false);
    }
  };

  // The name in the link only stands in while the server's answer loads; a failed lookup never keeps it on screen.
  const requestedName = !info && !error ? (param("client_name") ?? "") : "";
  const applicationName = info?.application.name || requestedName || environment.app.name;
  const scopes = info?.scopes ?? scope.split(/\s+/).filter(Boolean).map((value) => ({ scope: value, description: null }));
  // Kept while "Not you?" signs out and the page navigates, so the account row does not vanish mid-switch.
  const lastUser = useRef<ReturnType<typeof currentUser>>(null);
  const liveUser = runtime.user ?? currentUser(orbit);
  if (liveUser || !switching) lastUser.current = liveUser;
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

  return (
    <div className="flex w-full items-center justify-center px-4 py-6">
      <AuthCard
        title={t("oauthConsent.title", { applicationName })}
        subtitle={t("oauthConsent.subtitle", { applicationName, instanceName: environment.app.name })}
        showLogo={false}
        eyebrow={<ConsentLogos applicationName={applicationName} logoUrl={info?.application.logoUrl ?? null} />}
      >
        <FormError message={error} />
        {user ? (
          <div
            role="group"
            aria-label={t("oauthConsent.signedInAs", { identifier: userIdentifier || userName })}
            className="flex items-center gap-3 rounded-lg border bg-muted/40 py-2.5 ps-3 pe-2"
          >
            <Avatar className="size-8">
              {user.image_url ? <AvatarImage src={user.image_url} alt="" /> : null}
              <AvatarFallback className="text-xs">{initials(user)}</AvatarFallback>
            </Avatar>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm leading-snug font-medium">{userName}</p>
              {userIdentifier && userIdentifier !== userName ? (
                <p className="truncate text-xs leading-snug text-muted-foreground">{userIdentifier}</p>
              ) : null}
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 shrink-0 px-2 text-xs font-medium"
              disabled={busy || switching}
              onClick={() => void switchAccount()}
            >
              {switching ? <Loader2Icon className="size-3.5 animate-spin" aria-hidden="true" /> : null}
              {t("oauthConsent.switchAccount")}
            </Button>
          </div>
        ) : null}
        {!info && !error ? (
          <div role="status" aria-label={t("oauthConsent.loading")} className="flex flex-col gap-3">
            <Skeleton className="h-4 w-1/2" />
            {[0, 1, 2].map((row) => (
              <div key={row} className="flex items-center gap-3">
                <Skeleton className="size-7 rounded-md" />
                <Skeleton className="h-4 flex-1" />
              </div>
            ))}
          </div>
        ) : null}
        {info ? (
          <section aria-labelledby={scopesHeadingId} className="flex flex-col gap-3">
            <h3 id={scopesHeadingId} className="text-sm font-medium">
              {t("oauthConsent.scopesTitle", { applicationName })}
            </h3>
            <ul className="flex flex-col gap-2.5">
              {scopes.map((entry) => {
                const Icon = SCOPE_ICONS[entry.scope] ?? KeyRoundIcon;
                return (
                  <li key={entry.scope} className="flex items-center gap-3">
                    <span className="flex size-7 shrink-0 items-center justify-center rounded-md border bg-muted/40 text-muted-foreground">
                      <Icon className="size-3.5" aria-hidden="true" />
                    </span>
                    <span className="min-w-0 flex-1 text-sm leading-snug">{scopeLabel(t, entry)}</span>
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}
        <div className="flex flex-col gap-3 border-t pt-5">
          <div className="flex flex-col gap-2 sm:flex-row-reverse">
            <Button
              type="button"
              disabled={busy || switching || !info}
              {...ep("formButtonPrimary", "w-full sm:w-auto sm:flex-1")}
              onClick={() => void decide(true)}
            >
              {busy ? <Loader2Icon className="size-4 animate-spin" aria-hidden="true" /> : null}
              {t("oauthConsent.allow")}
            </Button>
            <Button
              type="button"
              variant="outline"
              // `sm:` only: stacked in a column, `flex: 1` would collapse the buttons to nothing.
              className="w-full sm:w-auto sm:flex-1"
              disabled={busy || switching || !info}
              onClick={() => void decide(false)}
            >
              {t("oauthConsent.deny")}
            </Button>
          </div>
          <p className="text-center text-xs leading-relaxed text-pretty text-muted-foreground">
            {t("oauthConsent.notice", { applicationName })}
          </p>
        </div>
      </AuthCard>
    </div>
  );
}

const SCOPE_ICONS: Record<string, LucideIcon> = {
  openid: IdCardIcon,
  profile: UserRoundIcon,
  email: MailIcon,
  phone: PhoneIcon,
  address: MapPinIcon,
  offline_access: RefreshCwIcon,
  organizations: Building2Icon,
  groups: UsersRoundIcon,
};

/** The requesting app and this instance side by side, so it is clear who asks and whose account answers. */
function ConsentLogos({ applicationName, logoUrl }: { applicationName: string; logoUrl: string | null }) {
  const { environment } = useAuthRuntime();
  const appearance = useAuthAppearance();
  const layout = appearance.layout ?? {};
  const instanceLogo = layout.logoImageUrl || environment.app.logoUrl;
  const showInstance = (layout.logoPlacement ?? "inside") !== "none";
  const tile = "flex size-12 items-center justify-center overflow-hidden rounded-xl border bg-card shadow-xs";
  return (
    <div className="flex items-center gap-2" aria-hidden="true">
      <span className={tile}>
        {logoUrl ? (
          <img src={logoUrl} alt="" className="size-full object-cover" />
        ) : (
          <span className="text-sm font-semibold tracking-tight text-foreground">{applicationInitials(applicationName)}</span>
        )}
      </span>
      {showInstance ? (
        <>
          <span className="flex items-center gap-1 text-muted-foreground">
            <span className="w-3 border-t border-dashed border-input" />
            <ArrowLeftRightIcon className="size-3.5" />
            <span className="w-3 border-t border-dashed border-input" />
          </span>
          <span className={tile}>
            {instanceLogo ? (
              <img src={instanceLogo} alt="" className="size-7 object-contain" />
            ) : (
              <OrbitMark color="var(--primary)" className="size-7" />
            )}
          </span>
        </>
      ) : null}
    </div>
  );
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

function applicationInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase();
  return (words[0]!.charAt(0) + words[1]!.charAt(0)).toUpperCase();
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
