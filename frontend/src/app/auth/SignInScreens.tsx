import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ExternalLink, Fingerprint, KeyRound, Loader2 } from "lucide-react";
import { claimOwner, takeSetupCodeFromUrl } from "@/lib/auth/signInState";
import { PASSWORDS_DIFFER, signInWithPasskey, signInWithPassword } from "@/lib/auth/authClient";
import { OidcButtons } from "./OidcButtons";
import { HomeNetworkPicker, useHomeNetworkUsers } from "./HomeNetworkPicker";
import { useDesktopFrame, useDesktopSignIn, type BrowserSignIn } from "@/lib/desktopMode";
import { hasCapability, shellCall, shellInfo } from "@/lib/nativeShell";
import { RecoverySurface, useUsablePage } from "@/lib/RecoverySurface";
import { Notice } from "@/lib/ui/Notice";

/**
 * The screens SignInGate shows before anyone is signed in (TASK-1467 slice
 * 2b). They cover the page like UserGate's picker: nothing behind them is
 * mounted, so there is nothing to escape to.
 */

export function AuthScreen({ title, description, announce = false, children }: {
  title: string; description?: string; children: ReactNode;
  /** Starts at the title, so a screen reader says what just happened. */
  announce?: boolean;
}) {
  useUsablePage();
  useDesktopFrame(true, true);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (announce) heading.current?.focus(); }, [announce]);
  return (
    <main className="app-page-background fixed inset-0 z-popup flex min-h-dvh items-start justify-center overflow-y-auto px-4 py-8 text-white">
      {/* Auto margins centre it, but never push a tall list above the scroll top. */}
      <div className="my-auto w-full max-w-sm">
        <h1 ref={heading} tabIndex={announce ? -1 : undefined} className="text-center text-heading font-semibold text-white/90 outline-none">{title}</h1>
        {description ? <p className="mt-2 text-center text-reading text-white/60">{description}</p> : null}
        <div className="mt-8">{children}</div>
      </div>
    </main>
  );
}

/**
 * The one loading screen both gates show while they check who this is
 * (TASK-1564). Neutral on purpose: on an identity-proxy install the user is
 * already signed in, and a returning user's saved selection is still being
 * validated, so it never shows sign-in or picker copy.
 */
export function GateLoadingScreen({ phase = "signin", retry }: { phase?: "signin" | "identity"; retry?: () => void }) {
  return <RecoverySurface phase={phase} retry={retry} />;
}

const INPUT =
  "min-h-11 w-full rounded-xl border border-white/10 bg-white/[0.04] px-3 text-reading text-white/90 placeholder:text-white/25 focus-visible:border-cyan-300/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/40";
const PRIMARY =
  "inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl btn-raised btn-edged btn-lead px-6 text-reading font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 disabled:opacity-50";
export const SECONDARY =
  "inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl btn-raised btn-edged px-6 text-reading font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 disabled:opacity-50";

function Field({ id, label, hint, children }: { id: string; label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-body font-medium text-white/90">
        {label}
      </label>
      {children}
      {hint ? <p className="text-body text-white/60">{hint}</p> : null}
    </div>
  );
}

function FormError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <Notice tone="error">
      {message}
    </Notice>
  );
}

/**
 * The iPhone app's sign-in sheet: passkeys and Google don't work inside the app
 * itself (passkeys do in the Android app). The app reloads once it's signed in.
 */
function useIosSignIn(): BrowserSignIn | null {
  const [can, setCan] = useState(false);
  useEffect(() => {
    let active = true;
    void shellInfo().then((info) => { if (active) setCan(info?.platform === "ios" && hasCapability(info, "signIn")); });
    return () => { active = false; };
  }, []);
  return can ? () => shellCall<void>("signIn") : null;
}

/** Signing in through the browser, in the desktop and iPhone apps, whose own window can't use a passkey. */
export function useBrowserSignIn(): BrowserSignIn | null {
  const desktopSignIn = useDesktopSignIn();
  const iosSignIn = useIosSignIn();
  return desktopSignIn ?? iosSignIn;
}

/**
 * Email + password, a passkey or a provider; at home, a list of people first,
 * with the password form folded away. `onDone` re-checks the session.
 */
export function SignInForm({ onDone }: { onDone: () => void }) {
  const homeUsers = useHomeNetworkUsers();
  const browserSignIn = useBrowserSignIn();
  const [showPassword, setShowPassword] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState<"password" | "passkey" | "browser" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async (kind: "password" | "passkey", attempt: () => Promise<string | null>) => {
    setBusy(kind);
    setError(null);
    const problem = await attempt().catch((err: unknown) => (err instanceof Error ? err.message : "Sign-in failed"));
    setBusy(null);
    if (problem) setError(problem);
    else onDone();
  };

  // The desktop app reloads the window once the browser has signed it in.
  const browserTry = useRef(0);
  const signInInBrowser = async (go: BrowserSignIn) => {
    const mine = ++browserTry.current;
    setBusy("browser");
    setError(null);
    const problem = await go().then(() => null, (err: unknown) => typeof err === "string" ? err : "Couldn't sign in through your browser");
    // Opening the browser again replaces the earlier try.
    if (mine !== browserTry.current) return;
    setBusy(null);
    setError(problem);
  };
  // Waiting for the browser doesn't hold up signing in here instead.
  const locked = busy !== null && busy !== "browser";

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run("password", () => signInWithPassword(email.trim(), password));
  };

  // Nothing shows until we know whether you're at home, so the list never
  // pushes the form down under someone's finger.
  if (!homeUsers) {
    return <p role="status" className="flex justify-center"><Loader2 aria-hidden className="h-5 w-5 animate-spin text-white/60 motion-reduce:animate-none" /><span className="sr-only">Loading sign-in options…</span></p>;
  }
  const atHome = homeUsers.length > 0;
  const divider = (
    <div className="flex items-center gap-3 text-body text-white/60" aria-hidden>
      <span className="h-px flex-1 bg-white/10" />
      or
      <span className="h-px flex-1 bg-white/10" />
    </div>
  );

  return (
    <div className="space-y-6">
      {atHome ? <HomeNetworkPicker users={homeUsers} onDone={onDone} disabled={locked} /> : null}
      {atHome ? divider : null}
      {!atHome || showPassword ? <form onSubmit={submit} className="space-y-4">
        <Field id="sign-in-email" label="Email">
          <input id="sign-in-email" type="email" autoComplete="username webauthn" required value={email} onChange={(e) => setEmail(e.target.value)} className={INPUT} />
        </Field>
        <Field id="sign-in-password" label="Password">
          <input id="sign-in-password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} className={INPUT} />
        </Field>
        <FormError message={error} />
        <button type="submit" disabled={locked} className={PRIMARY}>
          {busy === "password" ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : <KeyRound aria-hidden className="h-4 w-4" />}
          Sign in
        </button>
        <details className="text-body text-white/60">
          <summary className="mx-auto flex min-h-11 w-fit cursor-pointer list-none items-center rounded-lg px-2 underline underline-offset-4 hover:text-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 [&::-webkit-details-marker]:hidden">
            Forgot password?
          </summary>
          <p className="text-center">
            If you’re the owner, open a terminal on the computer that runs BawtHub and run <code className="whitespace-nowrap text-white/90">bh reset-password</code>. It sets a new password and shows the email to sign in with. Nothing is deleted.
          </p>
        </details>
      </form> : <FormError message={error} />}
      {atHome ? null : divider}
      {browserSignIn ? (
        // Google refuses to sign in inside an app's window, and a Mac offers no passkeys there.
        <div className="space-y-2">
          <button type="button" disabled={locked} onClick={() => void signInInBrowser(browserSignIn)} className={SECONDARY}>
            {busy === "browser" ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : <ExternalLink aria-hidden className="h-4 w-4" />}
            {busy === "browser" ? "Open the browser again" : "Sign in with your browser"}
          </button>
          <p role="status" className="text-center text-body text-white/60">
            {busy === "browser" ? "Finish in your browser. This window continues by itself." : "For a passkey, Google or another provider."}
          </p>
        </div>
      ) : (
        <>
          <button type="button" disabled={locked} onClick={() => void run("passkey", signInWithPasskey)} className={SECONDARY}>
            {busy === "passkey" ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : <Fingerprint aria-hidden className="h-4 w-4" />}
            Sign in with a passkey
          </button>
          <OidcButtons auto={!atHome} />
        </>
      )}
      {atHome && !showPassword ? (
        <button type="button" disabled={locked} onClick={() => setShowPassword(true)} className={SECONDARY}>
          <KeyRound aria-hidden className="h-4 w-4" />
          Sign in with email and password
        </button>
      ) : null}
    </div>
  );
}

/** First run: claim the owner account with the setup code, then sign in. */
export function OwnerSetupForm({ onDone }: { onDone: () => void }) {
  const [fromInstaller] = useState(() => takeSetupCodeFromUrl());
  const [form, setForm] = useState({ code: fromInstaller, name: "", email: "", password: "" });
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [key]: e.target.value }));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (confirm !== form.password) {
      setError(PASSWORDS_DIFFER);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await claimOwner(form);
      const problem = await signInWithPassword(form.email.trim(), form.password);
      if (problem) throw new Error(`Your account was created, but sign-in failed: ${problem}`);
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Setup failed");
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-4">
      <Field
        id="setup-code"
        label="Setup code"
        hint={fromInstaller ? "Filled in by the installer." : "To get it, run the install line again on the computer BawtHub is on and choose Finish setup."}
      >
        <input id="setup-code" autoComplete="one-time-code" required maxLength={64} value={form.code} onChange={set("code")} className={`${INPUT} font-mono`} />
      </Field>
      <Field id="setup-name" label="Your name">
        <input id="setup-name" autoComplete="name" required maxLength={100} value={form.name} onChange={set("name")} className={INPUT} />
      </Field>
      <Field id="setup-email" label="Email">
        <input id="setup-email" type="email" autoComplete="email" required maxLength={254} value={form.email} onChange={set("email")} className={INPUT} />
      </Field>
      <Field id="setup-password" label="Password" hint="8 to 128 characters.">
        <input id="setup-password" type="password" autoComplete="new-password" required minLength={8} maxLength={128} value={form.password} onChange={set("password")} className={INPUT} />
      </Field>
      <Field id="setup-confirm" label="Confirm password">
        <input id="setup-confirm" type="password" autoComplete="new-password" required maxLength={128} value={confirm} onChange={(e) => setConfirm(e.target.value)} className={INPUT} />
      </Field>
      <FormError message={error} />
      <button type="submit" disabled={busy} className={PRIMARY}>
        {busy ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : null}
        Create owner account
      </button>
    </form>
  );
}
