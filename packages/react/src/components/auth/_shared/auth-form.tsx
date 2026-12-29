import { useEffect, useRef, useState, type ComponentPropsWithoutRef } from "react";
import { useLocalizations } from "../../../localization";
import { errorMessage } from "./api/errors";

interface AuthFormProps extends Omit<ComponentPropsWithoutRef<"form">, "onSubmit" | "onError"> {
  onSubmit: () => Promise<void>;
  onError: (message: string) => void;
  busy: boolean;
}

export function AuthForm({ onSubmit, onError, busy, ...props }: AuthFormProps) {
  const { t } = useLocalizations();
  const form = useRef<HTMLFormElement>(null);
  const submitting = useRef(false);
  const [attempts, setAttempts] = useState(0);

  // Wait for React to commit the errors. A page can host more than one auth widget.
  useEffect(() => {
    if (attempts) form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [attempts]);

  return (
    <form
      {...props}
      ref={form}
      method="post"
      noValidate
      onSubmit={async (event) => {
        event.preventDefault();
        if (busy || submitting.current) return;
        submitting.current = true;
        try {
          await onSubmit();
        } catch (error) {
          onError(errorMessage(t, error));
        } finally {
          submitting.current = false;
          setAttempts((count) => count + 1);
        }
      }}
    />
  );
}

/** Adopt browser edits before the first controlled rerender can overwrite them. */
export function useAutofill(onChange: (value: string) => void) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const node = input.current;
    if (!node) return;
    const sync = () => {
      if (node.value !== node.defaultValue) onChange(node.value);
    };
    sync();
    // Some password managers fill silently. Read the DOM before React handles submit.
    const form = node.form;
    form?.addEventListener("submit", sync);
    return () => form?.removeEventListener("submit", sync);
  }, [onChange]);
  return input;
}
