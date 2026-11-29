import { useEffect, useRef } from "react";
import { Button, Separator, cn } from "@orbitid/ui";
import { FingerprintIcon } from "lucide-react";
import { factorsOf } from "../../_shared/api";
import { useAuthRuntime, type TranslateFn } from "../../_shared/w6";
import { useComponentElements } from "../../_shared/appearance";
import type { SignInProps, SignInResource } from "../../_shared/types";
import type { SignInFlow } from "../flow";

export interface StepProps {
  flow: SignInFlow;
  props: SignInProps;
}

export function Divider() {
  const { t } = useAuthRuntime();
  const { ep } = useComponentElements();
  return (
    <div {...ep("dividerRow", "flex items-center gap-3")} role="separator">
      <Separator {...ep("dividerLine", "flex-1")} />
      <span {...ep("dividerText", "text-xs text-muted-foreground lowercase")}>{t("common.or")}</span>
      <Separator {...ep("dividerLine", "flex-1")} />
    </div>
  );
}

export function FooterSwitch({
  text,
  actionLabel,
  onClick,
}: {
  text: string;
  actionLabel: string;
  onClick: () => void;
}) {
  const { ep } = useComponentElements();
  return (
    <p {...ep("footerAction", "flex flex-wrap items-center justify-center gap-x-1 text-sm")}>
      <span {...ep("footerActionText", "text-muted-foreground")}>{text}</span>
      <Button
        type="button"
        variant="link"
        size="sm"
        onClick={onClick}
        {...ep("footerActionLink", "h-auto min-h-6 px-0 py-1 text-sm font-medium")}
      >
        {actionLabel}
      </Button>
    </p>
  );
}

export function LinkButton({ label, onClick }: { label: string; onClick: () => void }) {
  const { ep } = useComponentElements();
  return (
    <Button type="button" variant="link" size="sm" onClick={onClick} {...ep("formButtonSecondary", "h-auto min-h-6 px-0 py-1 text-sm font-medium")}>
      {label}
    </Button>
  );
}

/** The identifier being signed in, as a plain line of text with an edit link: no chip, no frame. */
export function IdentifierPreview({ value, onEdit }: { value: string; onEdit: () => void }) {
  const { t } = useAuthRuntime();
  const { ep } = useComponentElements();
  return (
    <div {...ep("identityPreview", "flex min-w-0 items-center justify-center gap-2 text-sm")}>
      <span {...ep("identityPreviewText", "min-w-0 truncate font-medium")} title={value}>
        {value}
      </span>
      <Button
        type="button"
        variant="link"
        size="sm"
        onClick={onEdit}
        {...ep("identityPreviewEditButton", "h-auto min-h-6 shrink-0 px-0 py-1 text-sm font-medium text-muted-foreground hover:text-foreground")}
      >
        {t("common.edit")}
      </Button>
    </div>
  );
}

export function identifierLabel(
  t: TranslateFn,
  identifiers: readonly string[],
): string {
  if (identifiers.length === 1) {
    if (identifiers[0] === "email_address") return t("formFieldLabel__emailAddress");
    if (identifiers[0] === "phone_number") return t("formFieldLabel__phoneNumber");
    if (identifiers[0] === "username") return t("formFieldLabel__username");
  }
  return t("signIn.start.identifierLabel");
}

export function identifierInputType(identifiers: readonly string[]): string {
  if (identifiers.length === 1 && identifiers[0] === "email_address") return "email";
  if (identifiers.length === 1 && identifiers[0] === "phone_number") return "tel";
  return "text";
}

export function identifierAutoComplete(identifiers: readonly string[]): string {
  if (identifiers.length === 1 && identifiers[0] === "phone_number") return "tel";
  if (identifiers.length === 1 && identifiers[0] === "username") return "username";
  return "username";
}

export function useConditionalPasskey(flow: SignInFlow, enabled: boolean) {
  const flowRef = useRef(flow);
  flowRef.current = flow;
  const started = useRef(false);

  useEffect(() => {
    if (!enabled || started.current || typeof window === "undefined") return;
    const credential = Reflect.get(window, "PublicKeyCredential");
    if (typeof credential !== "function") return;
    const isAvailable = Reflect.get(credential, "isConditionalMediationAvailable");
    if (typeof isAvailable !== "function") return;
    started.current = true;
    void (isAvailable as () => Promise<boolean>)
      .call(credential)
      .then((available) => {
        if (available) void flowRef.current.authenticateWithPasskey({ autofill: true });
      })
      .catch(() => undefined);
  }, [enabled]);
}

export function factorIdentifier(signIn: SignInResource | null): string {
  const factors = factorsOf(signIn, "first");
  const withIdentifier = factors.find((factor) => factor.safe_identifier);
  return withIdentifier?.safe_identifier ?? signIn?.identifier ?? "";
}

export function PasskeyButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  const { t } = useAuthRuntime();
  return (
    <Button type="button" variant="outline" className="w-full gap-2" disabled={disabled} onClick={onClick}>
      <FingerprintIcon className="size-4" aria-hidden="true" />
      {t("signIn.passkey.button")}
    </Button>
  );
}
