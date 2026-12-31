"use client";

import { useId, useState, type FormEvent, type ReactNode } from "react";
import { asSentence } from "@/lib/asSentence";
import {
  BOT_SECRET_NAME, EXPIRY_CHOICES, MAX_PURPOSE, SecretNameTaken, describeExpiry, editBotSecret, saveBotSecret, secretNameFrom,
  type BotSecret, type ExpiryChoice,
} from "@/lib/botSecrets";
import { Button, FormSheet, SecretField, useCloseEditor } from "@/lib/ui";

const BOX = "min-h-[44px] w-full rounded-lg border border-white/10 bg-black/30 px-3 text-body text-white placeholder:text-white/35 focus:border-emerald-300/50 focus:outline-none";
/** Most are kept, so Never leads here. */
const EXPIRIES = [...EXPIRY_CHOICES].sort((a, b) => Number(b.value === "never") - Number(a.value === "never"));

function Field({ label, hint, problem, children }: { label: string; hint?: string; problem?: boolean; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-body text-white/90">{label}</span>
      {children}
      {hint && <span className={`text-caption ${problem ? "text-red-300" : "text-white/65"}`}>{hint}</span>}
    </label>
  );
}

/** Add a secret, or edit one: its purpose, value and expiry. A stored value is never put in the box. */
export function SecretDialog({ secret, onClose }: { secret: BotSecret | null; onClose: () => void }) {
  const formId = useId();
  const [purpose, setPurpose] = useState(secret?.purpose ?? "");
  // Null until typed in: the name follows the purpose.
  const [typedName, setTypedName] = useState<string | null>(null);
  const [value, setValue] = useState("");
  const [expiry, setExpiry] = useState<ExpiryChoice | "keep">(secret ? "keep" : "never");
  const [busy, setBusy] = useState(false);
  // `name` is set when that name was refused, so the message goes once it changes.
  const [failure, setFailure] = useState<{ message: string; name?: string } | null>(null);

  const name = secret?.name ?? typedName ?? secretNameFrom(purpose);
  const error = failure && (failure.name ?? name) === name ? failure.message : null;
  const badName = !!name && !BOT_SECRET_NAME.test(name);
  const purposeChanged = purpose.trim() !== (secret?.purpose ?? "");
  const dirty = purposeChanged || !!value || !!typedName || expiry !== (secret ? "keep" : "never");
  const ready = secret ? dirty : !!value && !!name && !badName;

  const close = useCloseEditor(dirty, onClose);
  const requestClose = () => { if (!busy) close(); };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setFailure(null);
    try {
      if (secret) {
        await editBotSecret(secret.name, {
          value: value || undefined,
          purpose: purposeChanged ? purpose : undefined,
          expiry: expiry === "keep" ? undefined : expiry,
        });
      } else {
        await saveBotSecret(name, value, expiry === "keep" ? "never" : expiry, { purpose, createOnly: true });
      }
      onClose();
    } catch (err) {
      setFailure(err instanceof SecretNameTaken ? { message: err.message, name }
        : { message: `Couldn’t save it. ${asSentence(err instanceof Error ? err.message : "Try again")}` });
      setBusy(false);
    }
  };

  return (
    <FormSheet
      title={secret ? "Edit secret" : "Add a secret"}
      description="Stored encrypted. Bots read it by name."
      onClose={requestClose}
      keyboardViewport
      bodyClassName="flex-1 p-4 sm:p-6"
      footer={<div className="ml-auto flex gap-2">
        <Button variant="secondary" size="lg" className="min-h-[44px]" disabled={busy} onClick={requestClose}>Cancel</Button>
        <Button type="submit" form={formId} variant="primary" size="lg" className="min-h-[44px]" loading={busy} disabled={!ready}>
          {secret ? "Save" : "Add secret"}
        </Button>
      </div>}
    >
      <form id={formId} autoComplete="off" onSubmit={(event) => void save(event)} className="flex w-[29rem] max-w-full flex-col gap-4">
        <Field label="What is it for?">
          {/* Editing a phone's sheet starts without its keyboard, unless there is no purpose yet. */}
          <input autoFocus={!secret?.purpose} maxLength={MAX_PURPOSE} value={purpose} onChange={(e) => setPurpose(e.target.value)} className={BOX} />
        </Field>
        {secret ? (
          <div className="flex flex-col gap-1">
            <span className="text-body text-white/90">Name</span>
            <span className="break-all font-mono text-body text-white/65">{secret.name}</span>
            <span className="text-caption text-white/65">Bots’ scripts use this name, so it can’t change.</span>
          </div>
        ) : (
          <Field label="Name" problem={badName}
            hint={`${typedName === null && name ? "Filled in from the line above; change it if you like. " : ""}Lowercase letters, numbers, dashes, dots and underscores${badName ? ", starting with a letter or number" : ""}.`}>
            <input value={name} maxLength={63} autoCapitalize="none" autoCorrect="off" spellCheck={false} aria-invalid={badName || undefined}
              onChange={(e) => setTypedName(e.target.value.toLowerCase().replace(/\s/g, "-"))} className={`${BOX} font-mono`} />
          </Field>
        )}
        <Field label={secret ? "New value" : "Password or key"} hint={secret ? "Leave empty to keep the current one." : undefined}>
          <SecretField placeholder={secret ? "Keep current value" : undefined} value={value} onChange={(e) => setValue(e.target.value)} className={BOX} />
        </Field>
        <Field label="Expires">
          <select value={expiry} onChange={(e) => setExpiry(e.target.value as ExpiryChoice | "keep")}
            className="min-h-[44px] rounded-lg border border-white/10 bg-black/30 px-2 text-body text-white">
            {secret && <option value="keep">Keep as is ({describeExpiry(secret.expires_at).replace(/ ?expires ?/, "")})</option>}
            {EXPIRIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
          </select>
        </Field>
        {error && <p role="alert" className="rounded-lg bg-red-500/10 px-3 py-2 text-caption text-red-300">{error}</p>}
      </form>
    </FormSheet>
  );
}
