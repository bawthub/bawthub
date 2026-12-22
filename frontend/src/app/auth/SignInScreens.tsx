import { useState, type FormEvent, type ReactNode } from "react";
import { Fingerprint, KeyRound, Loader2 } from "lucide-react";
import { claimOwner, takeSetupCodeFromUrl } from "@/lib/auth/signInState";
import { signInWithPasskey, signInWithPassword } from "@/lib/auth/authClient";
import { OidcButtons } from "./OidcButtons";
import { HomeNetworkPicker, useHomeNetworkUsers } from "./HomeNetworkPicker";
import { RecoverySurface, useUsablePage } from "@/lib/RecoverySurface";

/**
 * The screens SignInGate shows before anyone is signed in (TASK-1467 slice
 * 2b). They cover the page like UserGate's picker: nothing behind them is
 * mounted, so there is nothing to escape to.
 */

export function AuthScreen({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  useUsablePage();
  return (
    <main className="app-page-background fixed inset-0 z-[1000] flex min-h-dvh items-start justify-center overflow-y-auto px-4 py-8 text-white">
      {/* Auto margins centre it, but never push a tall list above the scroll top. */}
      <div className="my-auto w-full max-w-sm">
        <h1 className="text-center text-heading font-semibold text-white/90">{title}</h1>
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
  "inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-cyan-500/20 px-6 text-reading font-medium text-cyan-50 ring-1 ring-cyan-300/30 transition-colors hover:bg-cyan-500/30 active:bg-cyan-500/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 disabled:opacity-50";
const SECONDARY =
  "inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-white/10 px-6 text-reading font-medium text-white/90 transition-colors hover:bg-white/15 active:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 disabled:opacity-50";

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
    <p role="alert" className="rounded-xl border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-body text-rose-100">
      {message}
    </p>
  );
}

/**
 * Email + password, a passkey or a provider; at home, a list of people first,
 * with the password form folded away. `onDone` re-checks the session.
 */
export function SignInForm({ onDone }: { onDone: () => void }) {
  const homeUsers = useHomeNetworkUsers();
  const [showPassword, setShowPassword] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState<"password" | "passkey" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async (kind: "password" | "passkey", attempt: () => Promise<string | null>) => {
    setBusy(kind);
    setError(null);
    const problem = await attempt().catch((err: unknown) => (err instanceof Error ? err.message : "Sign-in failed"));
    setBusy(null);
    if (problem) setError(problem);
    else onDone();
  };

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
      {atHome ? <HomeNetworkPicker users={homeUsers} onDone={onDone} disabled={busy !== null} /> : null}
      {atHome ? divider : null}
      {!atHome || showPassword ? <form onSubmit={submit} className="space-y-4">
        <Field id="sign-in-email" label="Email">
          <input id="sign-in-email" type="email" autoComplete="username webauthn" required value={email} onChange={(e) => setEmail(e.target.value)} className={INPUT} />
        </Field>
        <Field id="sign-in-password" label="Password">
          <input id="sign-in-password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} className={INPUT} />
        </Field>
        <FormError message={error} />
        <button type="submit" disabled={busy !== null} className={PRIMARY}>
          {busy === "password" ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : <KeyRound aria-hidden className="h-4 w-4" />}
          Sign in
        </button>
      </form> : <FormError message={error} />}
      {atHome ? null : divider}
      <button type="button" disabled={busy !== null} onClick={() => void run("passkey", signInWithPasskey)} className={SECONDARY}>
        {busy === "passkey" ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : <Fingerprint aria-hidden className="h-4 w-4" />}
        Sign in with a passkey
      </button>
      <OidcButtons auto={!atHome} />
      {atHome && !showPassword ? (
        <button type="button" disabled={busy !== null} onClick={() => setShowPassword(true)} className={SECONDARY}>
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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [key]: e.target.value }));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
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
        hint={fromInstaller ? "Filled in by the installer." : "Shown by the installer when it finishes, or saved in the setup-code file it names."}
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
      <FormError message={error} />
      <button type="submit" disabled={busy} className={PRIMARY}>
        {busy ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : null}
        Create owner account
      </button>
    </form>
  );
}
