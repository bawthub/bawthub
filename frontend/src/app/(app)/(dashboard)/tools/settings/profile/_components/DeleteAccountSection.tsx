"use client";

import { useId, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toolsApi } from "@/app/tools/api";
import { userProfilesKey } from "@/app/tools/profileEditorApi";
import { useBrowserSignIn } from "@/app/auth/SignInScreens";
import { sessionsEnabled } from "@/lib/auth/signInState";
import { useDeletedAccount, type AccountDeletionNext, type AccountDeletionState } from "@/lib/accountDeletion";
import { requestJson } from "@/lib/apiClient";
import { signInWithPasskey } from "@/lib/auth/authClient";
import { failureShownByCaller } from "@/lib/backgroundRequest";
import { useBackClosesViewer } from "@/lib/navigationGuard";
import { Button, Input } from "@/lib/ui";
import { PopupShell } from "@/lib/ui/PopupShell";

/** Delete your own account and what is yours on this server (TASK-4766). */

const PATH = "/api/account/deletion";
const PARTIAL = "Some of your data is deleted, but not all of it. Your account still works. Try again to finish.";

type Outcome = { next: AccountDeletionNext } | { problem: string; code: string | null; partial: boolean };

async function requestDeletion(body: { id: string; password?: string; handle?: string }): Promise<Outcome> {
  try {
    const response = await fetch(PATH, failureShownByCaller({
      method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    }));
    const answer = await response.json() as { deleted?: boolean; next?: AccountDeletionNext; error?: string; code?: string; partial?: boolean };
    if (answer.deleted && answer.next) return { next: answer.next };
    // Without `partial` the answer isn't the deletion's own, so nothing was started only if it was refused.
    const partial = answer.partial ?? response.status >= 500;
    return { problem: answer.error ?? PARTIAL, code: answer.code ?? null, partial };
  } catch {
    // It may still be running, or have finished: never say nothing was deleted.
    return { problem: "BawtHub stopped answering, so some of your data may be deleted. Try again to finish.", code: null, partial: true };
  }
}

export default function DeleteAccountSection({ userId, email }: { userId: string; email: string | null }) {
  const id = useId();
  const opener = useRef<HTMLButtonElement>(null);
  const [details, setDetails] = useState<AccountDeletionState | null>(null);
  const [partial, setPartial] = useState(false);
  // Read when asked, so the warnings are about the server as it is now.
  const open = useMutation({
    mutationFn: () => requestJson<AccountDeletionState>(PATH, failureShownByCaller(), "Couldn't open this"),
    onSuccess: setDetails,
  });

  return (
    <section className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-2)] p-4 sm:p-5" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`} className="text-reading font-semibold text-[var(--text-primary)]">Delete my account</h2>
      <p className="mt-0.5 text-caption text-[var(--text-secondary)]">Deletes your profile, chats and saved memories from this server.</p>
      <Button ref={opener} size="lg" className="mt-4 min-h-11" variant="danger" loading={open.isPending} onClick={() => open.mutate()}>Delete my account</Button>
      {open.error ? <p role="alert" className="mt-2 text-body text-rose-200">{open.error.message}</p> : null}
      {details?.id === userId ? (
        <DeleteAccountDialog
          details={details} email={email} partial={partial} onPartial={() => setPartial(true)}
          onClose={() => { setDetails(null); opener.current?.focus(); }}
        />
      ) : null}
    </section>
  );
}

function DeleteAccountDialog({ details, email, partial, onPartial, onClose }: {
  details: AccountDeletionState; email: string | null; partial: boolean; onPartial: () => void; onClose: () => void;
}) {
  const uid = useId();
  const { id, confirm, lastAdmin, others, connections } = details;
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const browserSignIn = useBrowserSignIn();
  const users = useQuery({ queryKey: userProfilesKey, queryFn: () => toolsApi.getProfiles("user"), retry: false });
  const name = users.data?.profiles.find((row) => row.entity_id === id)?.display_name?.trim();
  useBackClosesViewer(!busy);

  const safe = partial ? "Nothing more was deleted." : "Nothing was deleted.";
  const refuse = (text: string) => {
    setProblem(text);
    setBusy(false);
  };

  async function remove() {
    if (confirm === "password" && !typed) {
      refuse(partial ? "Deletion is incomplete. Enter your password to finish." : "Enter your password. Nothing was deleted.");
      field.current?.focus();
      return;
    }
    if (confirm === "handle" && typed.trim() !== id) {
      refuse(`That doesn't match ${id}. ${safe}`);
      field.current?.focus();
      return;
    }
    setProblem("");
    setBusy(true);
    // The apps' own windows can't use a passkey: a browser sign-in from the last few minutes counts instead.
    if (confirm === "passkey" && !browserSignIn) {
      const failed = await signInWithPasskey().catch((err: unknown) => (err instanceof Error ? err.message : "cancelled"));
      if (failed) {
        const cancelled = /cancel|abort|not allowed|timed out/i.test(failed);
        refuse(`${cancelled ? "Passkey check cancelled." : failed.replace(/[^.!?]$/, "$&.")} ${safe}`);
        return;
      }
    }
    const answer = await requestDeletion({
      id, ...(confirm === "password" ? { password: typed } : confirm === "handle" ? { handle: typed.trim() } : {}),
    });
    if ("next" in answer) {
      useDeletedAccount.setState({ next: answer.next });
      return;
    }
    if (answer.code === "passkey_required" && browserSignIn) {
      const failed = await browserSignIn().then(() => false, () => true);
      refuse(failed ? `Passkey check cancelled. ${safe}` : `Sign in with your passkey in the browser, then come back here and try again. ${safe}`);
      return;
    }
    if (answer.partial) {
      setTyped("");
      onPartial();
    }
    refuse(answer.partial ? answer.problem : `${answer.problem} ${safe}`);
    field.current?.focus();
  }

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!busy) void remove();
  };

  return (
    <PopupShell presentation="form" keyboardViewport labelledBy={`${uid}-title`} onClose={onClose} closeDisabled={busy}>
      <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
        <header className="flex shrink-0 items-start justify-between gap-3 border-b border-white/10 px-4 py-3">
          <div className="min-w-0">
            <h2 id={`${uid}-title`} className="text-title font-semibold text-white">Delete your account?</h2>
            <p className="mt-0.5 text-body text-white/80 [overflow-wrap:anywhere]">
              {name && name !== id ? <><span className="font-medium">{name}</span>{" "}</> : null}
              <span className="font-mono text-caption text-white/65">{id}</span>
            </p>
          </div>
          <Button type="button" variant="secondary" size="lg" autoFocus className="min-h-11 shrink-0" disabled={busy} onClick={onClose}>Cancel</Button>
        </header>
        <div className="min-h-0 min-w-0 flex-1 space-y-5 overflow-y-auto p-4">
          <div className="space-y-2 rounded-xl border border-amber-300/25 bg-amber-400/10 px-3 py-2.5 text-body text-amber-100">
            <p className="font-medium">This can&apos;t be undone.</p>
            {lastAdmin ? <p>You&apos;re the only administrator. Nobody can run this server until someone creates a new owner with a setup code.</p> : null}
            <p>AI accounts and keys stay connected. Remove yours in Settings first if you don&apos;t want others using them.</p>
            <p>Existing backups may still contain your data.</p>
          </div>
          <section className="space-y-2">
            <h3 className="text-reading font-semibold text-white">Deleted from this server</h3>
            <ul className="list-disc space-y-2 pl-5 text-body leading-relaxed text-white/80">
              <li>{sessionsEnabled() ? "Your profile and sign-in. Signs you out on every device." : "Your profile, and notifications to your phones and browsers"}</li>
              <li>Your chats and calls with every bot, with the files and pictures in them</li>
              <li>Memories your bots saved about you</li>
              <li>Your Playground, Studio pictures, schedules and reminders</li>
              {connections ? <li>Your email, calendar and Google connections</li> : null}
            </ul>
          </section>
          <section className="space-y-2">
            <h3 className="text-reading font-semibold text-white">What stays</h3>
            <ul className="list-disc space-y-2 pl-5 text-body leading-relaxed text-white/80">
              <li>Your bots and their settings</li>
              <li>Tasks, projects, files and code, including notes about you in them or in your bots&apos; own files</li>
              <li>Copies already sent to AI companies or other servers</li>
              <li>AI accounts and keys, and existing backups</li>
              <li>Records of approvals and changes to this server, without your name or anything you typed</li>
              <li>For about two days, spare copies of files your bots read or edited, and of replies read aloud</li>
              <li>Your ID in folder names, and in this server&apos;s logs until newer entries replace them</li>
              {others ? <li>Other people&apos;s profiles and chats</li> : null}
            </ul>
          </section>
        </div>
        <footer className="shrink-0 space-y-2 border-t border-white/10 px-4 py-3">
          {confirm === "passkey" ? null : (
            <div className="space-y-1.5">
              <label htmlFor={`${uid}-answer`} className="block text-body font-medium text-white/90 [overflow-wrap:anywhere]">
                {confirm === "password" ? "Your password" : `Type ${id} to confirm`}
              </label>
              {/* Tells a password manager which saved login to fill. */}
              {confirm === "password" && email ? <input type="text" autoComplete="username" value={email} readOnly hidden /> : null}
              <Input
                className="min-h-11" ref={field} id={`${uid}-answer`} value={typed} disabled={busy}
                type={confirm === "password" ? "password" : "text"}
                autoComplete={confirm === "password" ? "current-password" : "off"}
                autoCapitalize="none" spellCheck={false}
                aria-describedby={problem ? `${uid}-problem` : undefined}
                onChange={(event) => setTyped(event.target.value)}
              />
            </div>
          )}
          {problem ? <p id={`${uid}-problem`} role="alert" className="text-body text-rose-200">{problem}</p> : null}
          <Button type="submit" variant="danger" size="lg" className="min-h-11 w-full" disabled={busy}>
            {busy ? "Deleting…" : partial ? "Finish deleting" : confirm === "passkey" ? "Confirm with passkey and delete" : "Delete my account"}
          </Button>
        </footer>
      </form>
    </PopupShell>
  );
}
