import { useEffect, type ReactNode } from "react";
import { invitationRedirectUrl } from "@orbitid/shared";
import { getApiUrl } from "../../lib/api";
import { ThemeToggle } from "../../components/layout/theme-toggle";

/** The pages the server sends to the hosted sign-in to be resumed afterwards. */
const RETURN_PATHS = new Set(["/oauth/authorize", "/oauth/device"]);

/** Only resume this instance's OAuth pages and its canonical organization invitation endpoint. */
export function oauthReturnUrl(raw: string | null, origin: string = window.location.origin): string | null {
  const value = raw?.trim();
  if (!value || /[\u0000-\u001f\\]/.test(value)) return null;
  let url: URL;
  try {
    url = new URL(value, origin);
  } catch {
    return null;
  }
  if (url.origin !== origin || (url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) {
    return null;
  }
  if (RETURN_PATHS.has(url.pathname)) return url.toString();
  // Check the original invitation path before URL normalization can erase dot segments.
  return invitationRedirectUrl(raw, { frontendApi: getApiUrl(), origin }) ?? null;
}

/** The page around a form the instance hosts for its users (sign-in, OAuth consent): just the form, no console. */
export function HostedLayout({ title, children }: { title: string; children: ReactNode }) {
  useEffect(() => {
    document.title = title;
  }, [title]);
  return (
    <div className="relative flex min-h-svh items-center justify-center bg-background px-2 py-12 sm:px-6">
      <div className="absolute top-2.5 right-6">
        <ThemeToggle />
      </div>
      {/* The SDK card keeps a 1rem gutter of its own: the column is the card's 25rem plus that gutter, so the card is
          never squeezed, and the page adds only the little a phone still needs. */}
      <main aria-label={title} className="w-full max-w-[27rem] min-w-0">
        <h1 className="sr-only">{title}</h1>
        {children}
      </main>
    </div>
  );
}
