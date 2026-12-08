"use client";

import { useState } from "react";
import { Fingerprint, Loader2, Plus, Trash2 } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Input } from "@/lib/ui";
import { addPasskey, deletePasskey, listPasskeys, PROXY_ENROLL_UNAVAILABLE, signInWithPasskey, startOwnerEnroll } from "@/lib/auth/authClient";
import { formatRelativeTime } from "@/app/(app)/(dashboard)/tools/_lib/dates";
import { OidcButtons } from "@/app/auth/OidcButtons";

/**
 * Sign-in methods for the signed-in account (TASK-1467 slice 2b): list, add
 * and remove passkeys. Rendered when sessions are on, or in the enroll
 * transition (enrollOnly). There, without a session, Add first asks the server
 * for a short owner session; it is granted only to the owner already verified
 * by a trusted identity proxy (TASK-2426, TASK-2544). A site without that
 * proxy offers passkey sign-in instead, after which Add works as usual.
 */

const PASSKEYS_KEY = ["auth", "passkeys"] as const;
const PENDING_NAME_KEY = "bawthub.passkey.pendingName";

export default function SignInSection({ enrollOnly = false }: { enrollOnly?: boolean }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(() => {
    try {
      const pending = sessionStorage.getItem(PENDING_NAME_KEY);
      sessionStorage.removeItem(PENDING_NAME_KEY);
      return pending ?? "";
    } catch {
      return "";
    }
  });
  const [error, setError] = useState<string | null>(null);
  const [needsSignIn, setNeedsSignIn] = useState(false);
  const [proxySignInUrl, setProxySignInUrl] = useState<string>();
  const passkeys = useQuery({ queryKey: PASSKEYS_KEY, queryFn: listPasskeys, retry: 1 });
  const refresh = () => queryClient.invalidateQueries({ queryKey: PASSKEYS_KEY });

  const add = useMutation({
    mutationFn: async () => {
      // Enroll transition with no session yet: the owner, already verified by
      // the site's login proxy, gets a short session for adding passkeys.
      if (enrollOnly && passkeys.isError) {
        const refused = await startOwnerEnroll();
        if (refused) {
          if (refused.signInUrl) {
            // Not signed in to the site's login yet: go there now and come
            // back here with the name kept, so the next press adds the passkey.
            try {
              sessionStorage.setItem(PENDING_NAME_KEY, name);
            } catch {
              // Storage refused: the name is simply typed again.
            }
            setProxySignInUrl(refused.signInUrl);
            window.location.assign(refused.signInUrl);
            return;
          }
          if (refused.code !== PROXY_ENROLL_UNAVAILABLE) throw new Error(refused.message);
          setNeedsSignIn(true);
          throw new Error(
            "If you already have a passkey that works on this site, sign in with it below. Otherwise, ask your site administrator to enable passkey setup here.",
          );
        }
      }
      const problem = await addPasskey(name.trim());
      if (problem) throw new Error(problem);
    },
    onMutate: () => {
      setError(null);
      setNeedsSignIn(false);
      setProxySignInUrl(undefined);
    },
    onSuccess: () => {
      setName("");
      void refresh();
    },
    onError: (err) => setError(err.message),
  });

  const signIn = useMutation({
    mutationFn: async () => {
      const problem = await signInWithPasskey();
      if (problem) throw new Error(problem);
    },
    onMutate: () => setError(null),
    onSuccess: () => {
      setNeedsSignIn(false);
      void refresh();
    },
    onError: (err) => setError(err.message),
  });

  const remove = useMutation({
    mutationFn: deletePasskey,
    onMutate: () => setError(null),
    onSuccess: () => void refresh(),
    onError: (err) => setError(err.message),
  });

  return (
    <section className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-2)] p-4 sm:p-5" aria-labelledby="sign-in-methods-title">
      <h2 id="sign-in-methods-title" className="text-reading font-semibold text-[var(--text-primary)]">
        Passkeys
      </h2>
      <p className="mt-0.5 text-caption text-[var(--text-secondary)]">
        Sign in with this device&apos;s screen lock or a security key instead of your password.
      </p>

      <div className="mt-4 space-y-2">
        {passkeys.isPending ? (
          <p className="inline-flex items-center gap-2 text-body text-white/60">
            <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> Loading passkeys…
          </p>
        ) : passkeys.isError && enrollOnly ? (
          <p className="text-body text-white/60">Not signed in. Sign in with a passkey you already have, or add one for this device.</p>
        ) : passkeys.isError ? (
          <p role="alert" className="text-body text-rose-200">{passkeys.error.message}</p>
        ) : passkeys.data.length === 0 ? (
          <p className="text-body text-white/60">No passkeys yet.</p>
        ) : (
          <ul className="space-y-2">
            {passkeys.data.map((key) => (
              <li key={key.id} className="flex items-center gap-3 rounded-xl border border-white/10 px-3 py-2">
                <Fingerprint aria-hidden className="h-4 w-4 shrink-0 text-white/60" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body font-medium text-white/90">{key.name || "Passkey"}</span>
                  <span className="block truncate text-caption text-white/60">
                    {key.backedUp ? "Synced" : "This device only"}
                    {key.createdAt ? ` · added ${formatRelativeTime(key.createdAt)}` : ""}
                  </span>
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Remove ${key.name || "passkey"}`}
                  disabled={remove.isPending}
                  onClick={() => remove.mutate(key.id)}
                >
                  <Trash2 aria-hidden className="h-4 w-4" />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <form
        className="mt-4 flex flex-col gap-2 sm:flex-row"
        onSubmit={(e) => {
          e.preventDefault();
          add.mutate();
        }}
      >
        <label htmlFor="passkey-name" className="sr-only">
          Passkey name
        </label>
        <Input
          id="passkey-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Name (e.g. Laptop)"
          maxLength={64}
          className="sm:max-w-xs"
        />
        <Button type="submit" variant="secondary" loading={add.isPending}>
          <Plus aria-hidden className="h-4 w-4" /> Add a passkey
        </Button>
      </form>
      {error ? (
        <p role="alert" className="mt-2 text-body text-rose-200">
          {error}
        </p>
      ) : null}
      {proxySignInUrl ? (
        <a
          href={proxySignInUrl}
          referrerPolicy="no-referrer"
          className="mt-2 inline-flex min-h-11 min-w-11 items-center rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--surface-1)] px-3.5 text-caption font-medium text-[var(--text-primary)] hover:bg-[var(--surface-2)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
        >
          Sign in
        </a>
      ) : null}
      {/* Not signed in during the enroll transition: an existing passkey for
          this domain signs in directly, one press (TASK-1485). */}
      {needsSignIn || (enrollOnly && passkeys.isError) ? (
        <Button className="mt-2" variant="secondary" loading={signIn.isPending} onClick={() => signIn.mutate()}>
          <Fingerprint aria-hidden className="h-4 w-4" /> Sign in with a passkey
        </Button>
      ) : null}
      {enrollOnly ? null : <div className="mt-4"><OidcButtons link /></div>}
    </section>
  );
}
