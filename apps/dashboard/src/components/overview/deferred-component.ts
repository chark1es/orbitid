import { createContext, createElement, useContext, useEffect, useState, type ComponentType, type ReactNode } from "react";

export type DeferredComponent<P extends object = object> = ((props: P) => ReactNode) & {
  /** Starts downloading the component's code; safe to call any number of times. */
  preload: () => void;
};

export const DeferredFallback = createContext<ReactNode>(null);

/** Load the chart without React's minimum Suspense display time, keeping the rest of Overview interactive. */
export function deferredComponent<P extends object = object>(load: () => Promise<{ default: ComponentType<P> }>): DeferredComponent<P> {
  let loaded: ComponentType<P> | null = null;
  let loading: Promise<ComponentType<P>> | null = null;
  const start = () =>
    (loading ??= load().then(
      (module) => (loaded = module.default),
      (error: unknown) => {
        // A failed download (an upgrade replaced the chunk, a blip) is retried by the next attempt.
        loading = null;
        throw error;
      },
    ));

  function Deferred(props: P) {
    const fallback = useContext(DeferredFallback);
    const [component, setComponent] = useState<ComponentType<P> | null>(() => loaded);
    const [failure, setFailure] = useState<{ error: unknown } | null>(null);
    useEffect(() => {
      if (component) return;
      let live = true;
      start().then(
        (ready) => live && setComponent(() => ready),
        (error: unknown) => live && setFailure({ error }),
      );
      return () => {
        live = false;
      };
    }, [component]);
    // Same as a rejected `lazy()`: the nearest error boundary handles it.
    if (failure) throw failure.error;
    return component ? createElement(component, props) : fallback;
  }

  return Object.assign(Deferred, {
    preload: () => {
      start().catch(() => {});
    },
  });
}
