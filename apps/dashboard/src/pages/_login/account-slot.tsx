import { useEffect, useState, type ReactNode } from "react";
import { Skeleton } from "@orbitid/ui";
import { useQuery } from "@tanstack/react-query";
import { fetchHealth } from "../../lib/instance";
import { FormError } from "./form-error";

export type AccountSignInModule = typeof import("./account-sign-in");

/**
 * The SDK forms are loaded by hand rather than with `lazy()`: React holds a Suspense boundary's content back until its
 * fallback has been visible for ~300 ms, which delayed the form (and the SDK's own requests) on every visit, even with
 * the chunk in cache.
 */
let accountSignIn: AccountSignInModule | null = null;
let accountSignInLoading: Promise<AccountSignInModule> | null = null;

export function loadAccountSignIn(): Promise<AccountSignInModule> {
  accountSignInLoading ??= import("./account-sign-in").then(
    (module) => {
      accountSignIn = module;
      // In production the key arrives with the page: start the SDK's requests before the form even renders.
      const injected = window.__ORBITID__?.publishableKey;
      if (injected) module.prepareAccountSignIn(injected);
      return module;
    },
    (error: unknown) => {
      accountSignInLoading = null;
      throw error;
    },
  );
  return accountSignInLoading;
}

function useAccountSignInModule(): { module: AccountSignInModule | null; failed: boolean } {
  const [module, setModule] = useState(accountSignIn);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (module) return;
    let live = true;
    loadAccountSignIn().then(
      (loaded) => live && setModule(loaded),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [module]);
  return { module, failed };
}

/**
 * Renders one of the SDK's account forms once its code and the instance's publishable key are both here. The key comes
 * with the page from the server; the Vite dev server has to ask `/health` for it.
 */
export function AccountSlot({ children }: { children: (module: AccountSignInModule, publishableKey: string) => ReactNode }) {
  const injected = typeof window === "undefined" ? undefined : window.__ORBITID__?.publishableKey;
  const health = useQuery({
    queryKey: ["health", "publishable-key"],
    queryFn: fetchHealth,
    enabled: !injected,
    staleTime: Infinity,
  });
  const publishableKey = injected || health.data?.publishable_key;
  const { module, failed } = useAccountSignInModule();
  if (health.isError || failed) {
    return (
      <FormError id="sign-in-unavailable" title="Sign-in is unavailable" message="The instance did not answer. Check that the server is running, then reload this page." />
    );
  }
  if (!publishableKey || !module) {
    return (
      <div className="space-y-4" aria-hidden>
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-full" />
      </div>
    );
  }
  return children(module, publishableKey);
}
