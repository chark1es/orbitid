import { useEffect, type ReactNode } from "react";
import { ThemeToggle } from "../../components/layout/theme-toggle";

/** The pages the server sends to the hosted sign-in to be resumed afterwards. */
const RETURN_PATHS = new Set(["/oauth/authorize", "/oauth/device"]);

/**
 * `redirect_url` when it is an authorize request or the device page on this instance, else `null`. The server only
 * sends those here, so anything else is someone else's link and is not followed.
 */
export function oauthReturnUrl(raw: string | null, origin: string = window.location.origin): string | null {
  const value = raw?.trim();
  if (!value || /[\u0000-\u001f\\]/.test(value)) return null;
  let url: URL;
  try {
    url = new URL(value, origin);
  } catch {
    return null;
  }
  if (url.origin !== origin || (url.protocol !== "https:" && url.protocol !== "http:") || !RETURN_PATHS.has(url.pathname)) {
    return null;
  }
  return url.toString();
}

/** The page around a form the instance hosts for its users (sign-in, OAuth consent): just the form, no console. */
export function HostedLayout({ title, children }: { title: string; children: ReactNode }) {
  useEffect(() => {
    document.title = title;
  }, [title]);
  return (
    <div className="relative flex min-h-svh items-center justify-center bg-background px-6 py-12">
      <div className="absolute top-2.5 right-6">
        <ThemeToggle />
      </div>
      <main aria-label={title} className="w-full max-w-[25rem] min-w-0">
        <h1 className="sr-only">{title}</h1>
        {children}
      </main>
    </div>
  );
}
