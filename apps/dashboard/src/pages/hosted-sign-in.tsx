import { useMemo } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { AccountSlot } from "./_login/account-slot";
import { HostedLayout, sameOriginReturnUrl } from "./_login/hosted-layout";

/**
 * `/sign-in`: where `/oauth/authorize` (and the device page) send someone who has to sign in when the instance is its
 * own home URL. After signing in, the browser goes back to `redirect_url`, which resumes the OAuth request.
 *
 * The form shows even when an account is already signed in: the server only sends a signed-in account here when the
 * client asked for a fresh sign-in (`prompt=login`, `max_age`, `login_hint` for another account).
 */
export default function HostedSignInPage() {
  const { search } = useLocation();
  const { returnUrl, loginHint } = useMemo(() => {
    const query = new URLSearchParams(search);
    return { returnUrl: sameOriginReturnUrl(query.get("redirect_url")), loginHint: query.get("login_hint") ?? undefined };
  }, [search]);

  // Nothing to go back to: this instance's own sign-in is the console's.
  if (!returnUrl) return <Navigate to="/login" replace />;

  return (
    <HostedLayout title="Sign in">
      <AccountSlot>
        {({ default: AccountSignIn }, publishableKey) => (
          <AccountSignIn publishableKey={publishableKey} redirectUrl={returnUrl} identifier={loginHint} />
        )}
      </AccountSlot>
    </HostedLayout>
  );
}
