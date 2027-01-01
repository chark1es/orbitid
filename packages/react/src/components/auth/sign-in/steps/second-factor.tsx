import { useState } from "react";
import {
  Button,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@orbitid/ui";
import { Loader2Icon } from "lucide-react";
import { factorsOf } from "../../_shared/api";
import { useAuthRuntime, type SignInFactorView, type TranslateFn } from "../../_shared/w6";
import { useComponentElements, usePortalClass } from "../../_shared/appearance";
import { FormError } from "../../_shared/form-error";
import { OtpField } from "../../_shared/otp-field";
import { ResendButton } from "../../_shared/resend-button";
import { secondFactorToAsk } from "../resume";
import { LinkButton, type StepProps } from "./shared";

function factorKey(factor: SignInFactorView): string {
  return `${factor.strategy}:${factor.phone_number_id ?? factor.email_address_id ?? ""}`;
}

export function SecondFactorStep({ flow }: StepProps) {
  const portalClass = usePortalClass();
  const runtime = useAuthRuntime();
  const { t, environment } = runtime;
  const { ep } = useComponentElements();
  const factors = factorsOf(flow.signIn, "second");
  const [selected, setSelected] = useState<SignInFactorView>(() => secondFactorToAsk(flow.signIn).factor ?? { strategy: "totp" });
  const { strategy } = selected;
  const codeLength = strategy === "totp" ? 6 : environment.verificationCodeLength;
  const [code, setCode] = useState("");
  const [trust, setTrust] = useState(true);
  const trustEnabled = environment.trustedDevices.enabled;

  const send = async (factor: SignInFactorView) => {
    await flow.prepareSecondFactor(factor.strategy, {
      ...(factor.phone_number_id ? { phoneNumberId: factor.phone_number_id } : {}),
      ...(factor.email_address_id ? { emailAddressId: factor.email_address_id } : {}),
    });
  };

  const changeFactor = async (key: string) => {
    const next = factors.find((factor) => factorKey(factor) === key);
    if (!next) return;
    setSelected(next);
    setCode("");
    flow.setError(null);
    if (next.strategy === "phone_code" || next.strategy === "email_code") await send(next);
  };

  const submit = () => {
    void flow.attemptSecondFactor({
      strategy,
      code,
      ...(trustEnabled && trust ? { trustDevice: true } : {}),
    });
  };

  return (
    <div className="flex flex-col gap-4">
      <FormError message={flow.error} />
      {factors.length > 1 ? (
        <div className="flex flex-col gap-1.5">
          <Label className="text-sm font-medium">{t("signIn.secondFactor.useAnotherMethod")}</Label>
          <Select value={factorKey(selected)} onValueChange={(key) => void changeFactor(key)} disabled={flow.busy}>
            <SelectTrigger aria-label={t("signIn.secondFactor.useAnotherMethod")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent className={portalClass()}>
              {factors.map((factor) => {
                const key = factorKey(factor);
                const targets = factors.filter((other) => other.strategy === factor.strategy);
                return (
                  <SelectItem key={key} value={key}>
                    {labelForSecondFactor(t, factor.strategy)}
                    {targets.length > 1 && ` (${factor.safe_identifier ?? targets.indexOf(factor) + 1})`}
                  </SelectItem>
                );
              })}
            </SelectContent>
          </Select>
        </div>
      ) : null}
      <p className="text-sm text-muted-foreground">{labelForSecondFactor(t, strategy)}</p>
      {strategy === "backup_code" ? (
        <Input
          value={code}
          onChange={(event) => setCode(event.target.value.trim())}
          autoComplete="one-time-code"
          aria-label={t("formFieldLabel__code")}
          placeholder={t("signIn.secondFactor.backupCode")}
          autoFocus
          disabled={flow.busy}
        />
      ) : (
        <OtpField
          length={codeLength}
          value={code}
          onChange={setCode}
          onComplete={(value) =>
            void flow.attemptSecondFactor({
              strategy,
              code: value,
              ...(trustEnabled && trust ? { trustDevice: true } : {}),
            })
          }
          label={t("formFieldLabel__code")}
          disabled={flow.busy}
          autoFocus
        />
      )}
      {trustEnabled ? (
        <div className="flex items-center justify-between gap-3 rounded-md border p-3">
          <Label htmlFor="trust-this-browser" className="text-sm font-normal">
            {t("signIn.secondFactor.trustDevice", { days: environment.trustedDevices.days })}
          </Label>
          <input
            id="trust-this-browser"
            type="checkbox"
            className="size-4 accent-foreground"
            checked={trust}
            onChange={(event) => setTrust(event.target.checked)}
            disabled={flow.busy}
          />
        </div>
      ) : null}
      <Button
        type="button"
        disabled={flow.busy || (strategy === "backup_code" ? code.length < 8 : code.length !== codeLength)}
        {...ep("formButtonPrimary", "w-full")}
        onClick={submit}
      >
        {flow.busy ? <Loader2Icon className="size-4 animate-spin" aria-hidden="true" /> : null}
        {t("signIn.secondFactor.action")}
      </Button>
      {strategy === "phone_code" || strategy === "email_code" ? (
        <ResendButton onResend={() => send(selected)} disabled={flow.busy} />
      ) : null}
      <div className="flex justify-center">
        <LinkButton label={t("signIn.chooseStrategy.title")} onClick={() => flow.go("choose-strategy")} />
      </div>
    </div>
  );
}

function labelForSecondFactor(t: TranslateFn, strategy: string): string {
  if (strategy === "phone_code") return t("signIn.secondFactor.methodPhoneCode");
  if (strategy === "email_code") return t("signIn.secondFactor.methodEmailCode");
  if (strategy === "backup_code") return t("signIn.secondFactor.methodBackupCode");
  return t("signIn.secondFactor.methodTotp");
}
