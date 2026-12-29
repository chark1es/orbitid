import { useRouter, type ErrorComponentProps } from "@tanstack/react-router";
import { useEffect } from "react";

export default function ErrorPage({ error, reset }: ErrorComponentProps) {
  const router = useRouter();
  const message = error instanceof Error ? error.message : String(error);
  const digest = error instanceof Error && "digest" in error && typeof error.digest === "string" ? error.digest : null;
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <section className="border" role="alert">
      <div className="border-b px-5 py-4">
        <h1 className="text-lg">This page could not render</h1>
        <p className="mt-1 max-w-[70ch] text-muted-foreground">
          The request failed before the page finished. If the instance is running, reload. If it is not, start it and
          check the key on the Setup page.
        </p>
      </div>
      <div className="space-y-3 p-5">
        <p className="font-data text-xs break-all text-signal">{message}</p>
        {digest ? <p className="font-data text-xs text-muted-foreground">Digest {digest}</p> : null}
        <button
          type="button"
          onClick={() => {
            void router.invalidate().then(reset);
          }}
          className="inline-flex h-8 items-center rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground"
        >
          Try again
        </button>
      </div>
    </section>
  );
}
