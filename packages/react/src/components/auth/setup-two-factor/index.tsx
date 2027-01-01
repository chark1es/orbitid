import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { Button, Label, cn } from "@orbitid/ui";
import { CopyIcon, DownloadIcon, Loader2Icon, ShieldCheckIcon } from "lucide-react";
import type { Appearance } from "../../../appearance/types";
import type { TOTPResource } from "../../../provider/types";
import { activateSession, AuthUIError, currentUser, errorMessage, findPhone, invokeMethod, preparePhoneVerification, refreshClient, toAuthError } from "../_shared/api";
import { AuthAppearanceScope, useComponentElements } from "../_shared/appearance";
import { AuthCard } from "../_shared/auth-card";
import { copyText, downloadText } from "../_shared/clipboard";
import { FormError } from "../_shared/form-error";
import { isRecord } from "../_shared/guards";
import { selectedSession } from "../_shared/api/session";
import { AuthLoadingScreen, EnrollmentContext } from "../_shared/loading";
import { OtpField } from "../_shared/otp-field";
import { PhoneInput } from "../_shared/phone-input";
import { useAuthRuntime, type PhoneNumberResource } from "../_shared/w6";
import { getOrCreatePhone, readBackupCodes } from "./enrollment";

export interface TwoFactorSetupProps {
  /** Pending session created by sign-in; activated once the second factor is verified. */
  sessionId?: string | null;
  /** Called after activation, in place of navigation. */
  onComplete?: () => void;
  /** Where to send the user after activation. */
  redirectUrl?: string;
  className?: string;
}

export interface SetupTwoFactorProps extends TwoFactorSetupProps {
  appearance?: Appearance;
}

type Phase = "totp" | "phone" | "phone-code" | "backup";

interface TotpSetup {
  secret: string;
  qrCode: string | null;
}

/**
 * Second-factor enrolment for a session the server created as `pending` (required MFA and no
 * factor yet). The pending session may only read `/me`, manage `/me/totp` and manage
 * `/me/phone_numbers`, so every request here stays inside that set. Verifying a factor makes
 * the server activate the session; `sessionId` is then passed to `setActive`.
 */
export function TwoFactorSetup({ sessionId, onComplete, redirectUrl, className }: TwoFactorSetupProps) {
  const runtime = useAuthRuntime();
  const { environment, orbit, t, navigate, user } = runtime;
  const { ep } = useComponentElements();
  const [phase, setPhase] = useState<Phase>("totp");
  const [totp, setTotp] = useState<TotpSetup | null>(null);
  const [retryTotp, setRetryTotp] = useState(false);
  const [codes, setCodes] = useState<string[]>([]);
  const [code, setCode] = useState("");
  const [phoneValue, setPhoneValue] = useState("");
  const [createdPhone, setCreatedPhone] = useState<{ value: string; resource: PhoneNumberResource } | null>(null);
  const [verifiedPhone, setVerifiedPhone] = useState<PhoneNumberResource | null>(null);
  const phone = createdPhone?.resource;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const startedRef = useRef(false);
  const expire = useContext(EnrollmentContext)?.expire;
  // A standalone setup captures its own session once. A routed setup must carry an explicit owner.
  const [target] = useState(() => expire ? sessionId : sessionId ?? orbit.session?.id);
  const [expired, setExpired] = useState(false);
  const retrying = verifiedPhone !== null || (phase === "totp" && retryTotp);
  const valid = selectedSession(orbit, target, phase === "backup" || retrying);
  useEffect(() => {
    if (expired || !valid) expire?.();
  }, [expired, valid, expire]);

  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const withSession = useCallback(async <T,>(action: (id: string) => Promise<T>, verified = false) => {
    if (target && selectedSession(orbit, target, verified)) {
      await refreshClient(orbit);
      if (mounted.current && selectedSession(orbit, target, verified)) return action(target);
    }
    throw new AuthUIError("client_state_invalid");
  }, [orbit, target]);

  const report = useCallback((caught: unknown) => {
    const code = toAuthError(caught).code;
    if (code === "client_state_invalid" || code === "authentication_invalid") setExpired(true);
    else setError(errorMessage(t, caught));
  }, [t]);

  const phoneSecondFactor =
    environment.attributes.phone_number.enabled && environment.attributes.phone_number.usedForSecondFactor;

  const startTotp = useCallback(async () => {
    if (!valid) return;
    if (!user?.createTOTP) return setError(t("common.internalError"));
    setBusy(true);
    setError(null);
    try {
      const result: TOTPResource = await withSession(() => user.createTOTP!());
      setTotp({
        secret: result.secret ?? "",
        qrCode: result.qr_code ?? result.qrCode ?? result.qrCodeUrl ?? null,
      });
      setPhase("totp");
    } catch (caught) {
      report(caught);
    } finally {
      setBusy(false);
    }
  }, [withSession, report, t, user, valid]);

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    void startTotp();
  }, [startTotp]);

  const finish = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      await withSession((id) => activateSession(orbit, id), true);
      await refreshClient(orbit);
      if (!mounted.current) return;
      if (!selectedSession(orbit, target, true)) return setExpired(true);
      if (orbit.session?.status !== "active") return setError(t("common.internalError"));
      // Cookie sync tolerates transient mint failures. Require a token before leaving the form.
      await orbit.session.getToken();
      if (!mounted.current) return;
      if (!selectedSession(orbit, target, true) || orbit.session.status !== "active") return setExpired(true);
      runtime.refresh();
      if (onComplete) onComplete();
      else if (redirectUrl) navigate(redirectUrl, { replace: true });
    } catch (caught) {
      report(caught);
    } finally {
      setBusy(false);
    }
  }, [withSession, navigate, onComplete, orbit, redirectUrl, report, runtime, t, target]);

  // Both writes activate the session before sending the response. A retry may find it committed.
  const enroll = useCallback((write: () => Promise<unknown>) => withSession(async () => {
    if (orbit.session?.status === "active") {
      const fresh = currentUser(orbit);
      const number = verifiedPhone && findPhone(fresh, verifiedPhone.id);
      const enrolled = verifiedPhone
        ? number?.reserved_for_second_factor && number.verification?.status === "verified"
        : fresh?.totp_enabled;
      if (!enrolled) throw new AuthUIError("client_state_invalid");
      return finish();
    }
    const result = await write();
    setCodes(readBackupCodes(result));
    setCode("");
    setPhase("backup");
    runtime.refresh();
  }, retrying), [withSession, orbit, verifiedPhone, finish, runtime, retrying]);

  const verifyTotp = useCallback(async (value: string) => {
    if (!user?.verifyTOTP) return setError(t("common.internalError"));
    setBusy(true);
    setError(null);
    try {
      await enroll(() => {
        setRetryTotp(true);
        return user.verifyTOTP!({ code: value });
      });
    } catch (caught) {
      const status = isRecord(caught) ? caught.status : undefined;
      const transient = typeof status === "number" ? !status || status >= 500 || status === 408
        : ["network", "network_error", "unexpected"].includes(toAuthError(caught).code);
      if (!transient) {
        setRetryTotp(false);
        setCode("");
      }
      report(caught);
    } finally {
      setBusy(false);
    }
  }, [enroll, report, t, user]);

  const enrollPhone = useCallback(async (verified: PhoneNumberResource, original?: PhoneNumberResource) => {
    // Keep the verified resource for retries even if the next refresh or default-factor update fails.
    setVerifiedPhone(verified);
    setCode("");
    setPhase("phone-code");
    try {
      await enroll(() => invokeMethod([verified, original], ["makeDefaultSecondFactor"]));
    } catch (caught) {
      if (toAuthError(caught).code !== "not_supported") throw caught;
      await enroll(() => invokeMethod([verified, original], ["setReservedForSecondFactor", "update"], { reserved: true }));
    }
  }, [enroll]);

  const sendPhoneCode = useCallback(async () => {
    const value = phoneValue.trim();
    if (!value) {
      setError(t("formFieldError__required"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const created = phone ?? await withSession(() => getOrCreatePhone(currentUser(orbit), value));
      setCreatedPhone({ value, resource: created });
      if (created.verification?.status === "verified") {
        await enrollPhone(created);
        return;
      }
      await withSession(() => preparePhoneVerification(created));
      setPhase("phone-code");
    } catch (caught) {
      report(caught);
    } finally {
      setBusy(false);
    }
  }, [withSession, orbit, phone, phoneValue, enrollPhone, report, t]);

  const verifyPhone = useCallback(
    async (value: string) => {
      if (!phone) {
        setError(t("common.internalError"));
        return;
      }
      setBusy(true);
      setError(null);
      try {
        const verified = verifiedPhone ?? await withSession(() =>
          invokeMethod<PhoneNumberResource>(phone, ["attemptVerification", "attempt_verification"], { code: value }),
        );
        await enrollPhone(verified ?? phone, phone);
      } catch (caught) {
        report(caught);
        setCode("");
      } finally {
        setBusy(false);
      }
    },
    [withSession, phone, verifiedPhone, enrollPhone, report, t],
  );

  if (expired || !valid) {
    if (expire) return null;
    return (
      <div>
        <FormError message={t("unstable__errors.attempt_superseded")} />
        <Button type="button" onClick={() => navigate(orbit.buildSignInUrl?.() ?? "/sign-in", { replace: true })}>
          {t("common.startOver")}
        </Button>
      </div>
    );
  }

  const retry = !totp ? startTotp : retryTotp && code.length === 6 ? () => verifyTotp(code) : undefined;
  return (
    <div className={cn("flex flex-col gap-4", className)}>
      <FormError message={error} onRetry={phase === "totp" ? retry : undefined} />

      {phase === "totp" ? (
        <>
          {totp ? (
            <>
              <p className="text-sm text-muted-foreground">{t("signIn.setupTwoFactor.scanQr")}</p>
              <div className="flex flex-col items-center gap-3">
                {totp.qrCode ? (
                  <img
                    src={totp.qrCode}
                    alt={t("userProfile.totp.qrAlt")}
                    data-testid="setup-two-factor-qr"
                    className="size-44 rounded-md border bg-white p-2"
                  />
                ) : null}
                {totp.secret ? (
                  <div className="flex w-full items-center gap-2 rounded-md border bg-muted/40 px-3 py-2">
                    <span className="text-xs font-medium text-muted-foreground">
                      {t("signIn.setupTwoFactor.secret")}
                    </span>
                    <code className="min-w-0 flex-1 truncate font-mono text-xs" data-testid="setup-two-factor-secret">
                      {totp.secret}
                    </code>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-7"
                      aria-label={t("signIn.setupTwoFactor.copySecret")}
                      onClick={() => void copyText(totp.secret)}
                    >
                      <CopyIcon className="size-3.5" aria-hidden="true" />
                    </Button>
                  </div>
                ) : null}
              </div>
              <OtpField
                value={code}
                onChange={setCode}
                onComplete={(value) => void verifyTotp(value)}
                label={t("signIn.setupTwoFactor.codeLabel")}
                disabled={busy}
                autoFocus
              />
              <Button
                type="button"
                disabled={busy || code.length < 6}
                {...ep("formButtonPrimary", "w-full")}
                onClick={() => void verifyTotp(code)}
              >
                {busy ? <Loader2Icon className="size-4 animate-spin" aria-hidden="true" /> : null}
                {t("signIn.setupTwoFactor.verify")}
              </Button>
            </>
          ) : busy ? (
            <div className="flex items-center justify-center gap-2 py-6 text-sm text-muted-foreground" aria-live="polite">
              <Loader2Icon className="size-4 animate-spin" aria-hidden="true" />
              {t("common.loading")}
            </div>
          ) : null}
          {phoneSecondFactor ? (
            <Button
              type="button"
              variant="link"
              className="h-auto min-h-6 px-0 py-1 text-sm font-medium"
              disabled={busy}
              onClick={() => {
                setError(null);
                setCode("");
                setPhase("phone");
              }}
            >
              {t("signIn.setupTwoFactor.usePhone")}
            </Button>
          ) : null}
        </>
      ) : null}

      {phase === "phone" ? (
        <>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="setup-two-factor-phone" className="text-sm font-medium">
              {t("signIn.setupTwoFactor.phoneLabel")}
            </Label>
            <PhoneInput
              id="setup-two-factor-phone"
              value={phoneValue}
              onChange={(value) => {
                if (createdPhone && value.trim() !== createdPhone.value) setCreatedPhone(null);
                setPhoneValue(value);
              }}
              disabled={busy}
              autoFocus
            />
          </div>
          <Button
            type="button"
            disabled={busy || phoneValue.trim().length === 0}
            {...ep("formButtonPrimary", "w-full")}
            onClick={() => void sendPhoneCode()}
          >
            {busy ? <Loader2Icon className="size-4 animate-spin" aria-hidden="true" /> : null}
            {t("signIn.setupTwoFactor.sendCode")}
          </Button>
          <Button
            type="button"
            variant="link"
            className="h-auto min-h-6 px-0 py-1 text-sm font-medium"
            disabled={busy}
            onClick={() => {
              setError(null);
              setPhase("totp");
            }}
          >
            {t("signIn.setupTwoFactor.useAuthenticator")}
          </Button>
        </>
      ) : null}

      {phase === "phone-code" ? (
        <>
          {!verifiedPhone ? (
            <OtpField
              length={environment.verificationCodeLength}
              value={code}
              onChange={setCode}
              onComplete={(value) => void verifyPhone(value)}
              label={t("signIn.setupTwoFactor.phoneCodeLabel")}
              disabled={busy}
              autoFocus
            />
          ) : null}
          <Button
            type="button"
            disabled={busy || (!verifiedPhone && code.length !== environment.verificationCodeLength)}
            {...ep("formButtonPrimary", "w-full")}
            onClick={() => void verifyPhone(code)}
          >
            {busy ? <Loader2Icon className="size-4 animate-spin" aria-hidden="true" /> : null}
            {t(verifiedPhone ? (busy ? "common.loading" : "common.tryAgain") : "signIn.setupTwoFactor.phoneVerify")}
          </Button>
        </>
      ) : null}

      {phase === "backup" ? (
        <>
          <div className="flex items-center gap-2">
            <ShieldCheckIcon className="size-5 text-go" aria-hidden="true" />
            <p className="text-sm font-medium">{t("signIn.setupTwoFactor.backupTitle")}</p>
          </div>
          {codes.length > 0 ? (
            <>
              <p className="text-sm text-muted-foreground">{t("signIn.setupTwoFactor.backupDescription")}</p>
              <div className="grid grid-cols-2 gap-2 rounded-md border bg-muted/40 p-3">
                {codes.map((backupCode) => (
                  <span key={backupCode} className="rounded bg-background px-2 py-1 text-center font-mono text-sm" data-testid="setup-two-factor-code">
                    {backupCode}
                  </span>
                ))}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="gap-1.5"
                  onClick={() => void copyText(codes.join("\n"))}
                >
                  <CopyIcon className="size-4" aria-hidden="true" />
                  {t("signIn.setupTwoFactor.backupCopy")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="gap-1.5"
                  onClick={() =>
                    downloadText(t("signIn.setupTwoFactor.backupFilename"), codes.join("\n"))
                  }
                >
                  <DownloadIcon className="size-4" aria-hidden="true" />
                  {t("signIn.setupTwoFactor.backupDownload")}
                </Button>
              </div>
            </>
          ) : null}
          <Button
            type="button"
            disabled={busy}
            {...ep("formButtonPrimary", "w-full")}
            onClick={() => void finish()}
          >
            {busy ? <Loader2Icon className="size-4 animate-spin" aria-hidden="true" /> : null}
            {t("signIn.setupTwoFactor.continue")}
          </Button>
        </>
      ) : null}
    </div>
  );
}

function SetupTwoFactorInner({ appearance: _appearance, ...props }: SetupTwoFactorProps) {
  const runtime = useAuthRuntime();
  const { t } = runtime;
  if (!runtime.loaded) return <AuthLoadingScreen />;
  return (
    <div className="flex w-full items-center justify-center px-4 py-6">
      <AuthCard
        title={t("signIn.setupTwoFactor.title")}
        subtitle={t("signIn.setupTwoFactor.subtitle")}
      >
        <TwoFactorSetup {...props} />
      </AuthCard>
    </div>
  );
}

/** Standalone required-MFA enrolment screen: the same step `<SignIn/>` renders, with its own card. */
export function SetupTwoFactor(props: SetupTwoFactorProps) {
  return (
    <AuthAppearanceScope appearance={props.appearance}>
      <SetupTwoFactorInner {...props} />
    </AuthAppearanceScope>
  );
}
