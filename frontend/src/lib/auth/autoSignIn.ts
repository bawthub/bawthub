/**
 * "Send people straight there" for one sign-in provider. After a sign-out, or
 * one trip to the provider that didn't sign anyone in, the BawtHub screen shows
 * instead, so nobody is bounced back and forth or locked out of local sign-in.
 * Signing in clears it.
 */
const KEY = "bawthub:show-sign-in";

export function showSignInScreen(): void {
  try { window.sessionStorage.setItem(KEY, "1"); } catch { /* storage blocked: canAutoSignIn says no */ }
}

export function allowAutoSignIn(): void {
  try { window.sessionStorage.removeItem(KEY); } catch { /* nothing stored */ }
}

export function canAutoSignIn(): boolean {
  try {
    if (new URLSearchParams(window.location.search).has("oidc_error")) return false;
    return window.sessionStorage.getItem(KEY) === null;
  } catch { return false; }
}
