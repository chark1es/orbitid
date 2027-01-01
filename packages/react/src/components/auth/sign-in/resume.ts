import { useEffect, useRef } from "react";
import { factorsOf } from "../_shared/api";
import { isSent, param } from "../_shared/callback";
import type { SignInResource } from "../_shared/types";
import type { SignInFactorView } from "../_shared/w6";
import type { SignInStep } from "./flow-steps";

/** Whether this attempt still waits for its first factor. */
export function takesFirstFactor(signIn: SignInResource | null): boolean {
  return signIn?.status === "needs_identifier" || signIn?.status === "needs_first_factor";
}

/** A discoverable passkey challenge alone cannot identify an account for other first factors. */
export function isUnidentifiedPasskey(signIn: SignInResource | null): boolean {
  return signIn?.status === "needs_first_factor" && !signIn.identifier &&
    signIn.first_factor_verification?.strategy === "passkey";
}

/** Autofill must leave other attempts alone, except for the challenge it left on an earlier page load. */
export function hasOtherAttempt(held: SignInResource | null | undefined, own: SignInResource | null): boolean {
  return !!held && !takesFirstFactor(own) && !isUnidentifiedPasskey(held);
}

/**
 * The second factor the form asks for first: the one whose code is already on its way, else the account's default. The
 * form must show the same one the flow prepares.
 */
export function secondFactorToAsk(signIn: SignInResource | null): {
  factor: SignInFactorView | undefined;
  alreadySent: boolean;
} {
  const factors = factorsOf(signIn, "second");
  const sent = signIn?.second_factor_verification;
  let prepared: SignInFactorView | undefined;
  if (sent?.phone_number_id || sent?.email_address_id) {
    prepared = factors.find((factor) =>
      factor.strategy === sent.strategy &&
      factor.phone_number_id === sent.phone_number_id &&
      factor.email_address_id === sent.email_address_id
    );
  } else if (isSent(sent)) {
    // Older snapshots only identify a strategy, so prefer its default target.
    const matching = factors.filter((factor) => factor.strategy === sent?.strategy);
    prepared = matching.find((factor) => factor.default) ?? matching[0];
  }
  if (prepared) return { factor: prepared, alreadySent: isSent(sent) };
  const factor = factors.find((factor) => factor.default) ??
    factors.find((factor) => factor.strategy === "totp") ?? factors[0];
  return { factor, alreadySent: false };
}

const FIRST_FACTOR_STEPS: readonly SignInStep[] = [
  "password",
  "email-code",
  "email-link",
  "phone-code",
  "reset-password-code",
];
const NEEDS_ATTEMPT: readonly SignInStep[] = [...FIRST_FACTOR_STEPS, "reset-password", "second-factor"];

/**
 * Reconcile completed factors on entry and history changes. Only the initial load may need to send
 * a second-factor code or restart an expired attempt.
 */
export function useResumedStep(
  step: SignInStep,
  signIn: SignInResource | null,
  flow: {
    hasSession: boolean;
    heldId?: string;
    replaceStep: (step: SignInStep) => void;
    enterSecondFactor: (signIn: SignInResource, replace?: boolean) => Promise<void>;
    startOver: () => void;
  },
): void {
  const previous = useRef<SignInStep | null>(null);
  useEffect(() => {
    if (previous.current === step) return;
    const initial = previous.current === null;
    previous.current = step;
    // A reload or Back can name a factor this attempt already completed. Leave other attempts alone.
    if (signIn?.id && signIn.id === flow.heldId && signIn.id === param("__orbit_attempt")) {
      const verification = signIn.first_factor_verification;
      if ((step === "reset-password" || step === "reset-password-code") && signIn.status === "needs_first_factor" &&
        verification?.strategy === "password" && verification.status === "unverified" &&
        verification.error?.code === "needs_second_factor") {
        flow.replaceStep("password");
        return;
      }
      const first = FIRST_FACTOR_STEPS.includes(step);
      if (signIn.status === "needs_new_password" && (first || step === "choose-strategy" || step === "second-factor")) {
        flow.replaceStep("reset-password");
        return;
      }
      // MFA still offers the chooser so the user can switch to a passkey.
      if (signIn.status === "needs_second_factor" && (first || step === "reset-password")) {
        if (initial) void flow.enterSecondFactor(signIn, true);
        else flow.replaceStep("second-factor");
        return;
      }
    }
    if (!initial) return;
    if (step === "second-factor" && signIn?.status === "needs_second_factor") {
      void flow.enterSecondFactor(signIn);
      return;
    }
    const resetIsOver = step === "reset-password" && signIn?.status !== "needs_new_password";
    const gone = resetIsOver || (NEEDS_ATTEMPT.includes(step) && !signIn);
    if (gone && !flow.hasSession) flow.startOver();
  }, [step]);
}
