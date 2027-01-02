"use client";

import { useId, useState, type FormEvent } from "react";
import { KeyRound, Loader2 } from "lucide-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button, Input } from "@/lib/ui";
import { useSaveSection } from "@/lib/ui/SaveBar";
import LoadError from "../../../_components/LoadError";
import { changePassword, hasPassword, PASSWORDS_DIFFER } from "@/lib/auth/authClient";

/** Change your own password (TASK-4886). A forgotten one is reset with `bh reset-password`. */

const EMPTY = { current: "", next: "", again: "" };

export default function PasswordSection({ email }: { email: string | null }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(EMPTY);
  const [mismatch, setMismatch] = useState(false);
  const account = useQuery({ queryKey: ["auth", "has-password"], queryFn: hasPassword, retry: 1 });
  const close = () => {
    setForm(EMPTY);
    setMismatch(false);
    setOpen(false);
  };
  const change = useMutation({
    mutationFn: () => changePassword(form.current, form.next),
    onSuccess: close,
  });
  useSaveSection({ dirty: open && Object.values(form).some(Boolean), discard: close });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (change.isPending) return;
    const differs = form.next !== form.again;
    setMismatch(differs);
    if (!differs) change.mutate();
  };
  const field = (key: keyof typeof EMPTY, label: string, isNew: boolean) => (
    <div className="space-y-1.5">
      <label htmlFor={`${id}-${key}`} className="block text-body font-medium text-white/90">{label}</label>
      <Input
        id={`${id}-${key}`}
        type="password"
        required
        autoFocus={key === "current"}
        autoComplete={isNew ? "new-password" : "current-password"}
        minLength={isNew ? 8 : undefined}
        maxLength={128}
        value={form[key]}
        disabled={change.isPending}
        onChange={(e) => {
          setMismatch(false);
          setForm({ ...form, [key]: e.target.value });
        }}
      />
    </div>
  );
  const problem = mismatch ? PASSWORDS_DIFFER : change.error?.message;

  return (
    <section className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-2)] p-4 sm:p-5" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`} className="text-reading font-semibold text-[var(--text-primary)]">Password</h2>
      {account.isPending ? (
        <p className="mt-4 inline-flex items-center gap-2 text-body text-white/60">
          <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> Loading…
        </p>
      ) : account.data === undefined ? (
        <LoadError className="mt-4" what="Your password" load={account} />
      ) : !account.data ? (
        <p className="mt-0.5 text-caption text-[var(--text-secondary)]">
          You sign in without a password. If this is the owner account, you can add a password by running <code>bh reset-password</code> on the computer that runs BawtHub.
        </p>
      ) : (
        <>
          <p className="mt-0.5 text-caption text-[var(--text-secondary)]">
            Changing it signs you out on your other browsers and phones.
          </p>
          {open ? (
            <form onSubmit={submit} className="mt-4 max-w-sm space-y-4">
              {/* Tells a password manager which saved login to update. */}
              {email ? <input type="text" autoComplete="username" value={email} readOnly hidden /> : null}
              {field("current", "Current password", false)}
              {field("next", "New password (at least 8 characters)", true)}
              {field("again", "Confirm new password", true)}
              {problem ? <p role="alert" className="text-body text-rose-200">{problem}</p> : null}
              <div className="flex flex-wrap gap-2">
                <Button type="submit" loading={change.isPending}>Change password</Button>
                <Button type="button" variant="secondary" disabled={change.isPending} onClick={() => { change.reset(); close(); }}>Cancel</Button>
              </div>
            </form>
          ) : (
            <Button className="mt-4" variant="secondary" onClick={() => { change.reset(); setOpen(true); }}>
              <KeyRound aria-hidden className="h-4 w-4" /> Change password
            </Button>
          )}
          <p role="status" className="text-body text-white/90">
            {change.isSuccess ? <span className="mt-2 block">Password changed. Your other browsers and phones are signed out.</span> : null}
          </p>
        </>
      )}
    </section>
  );
}
