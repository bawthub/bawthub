"use client";

/** The look shared by the forms a bot opens in chat for a secret or a provider's API key. */
import type React from "react";
import { Loader2, LockKeyhole } from "lucide-react";

export function SecretCardFrame({ title, purpose, status, error, children }: {
  title: React.ReactNode;
  purpose: string;
  status?: React.ReactNode;
  error: string | null;
  children: React.ReactNode;
}) {
  return (
    <div className="px-2.5 pb-2" data-testid="secret-request-card" onClick={(e) => e.stopPropagation()}>
      <div className="flex w-full max-w-[460px] flex-col gap-2 rounded-xl border border-emerald-300/30 bg-emerald-400/[0.06] px-3 py-2.5">
        <div className="flex items-start gap-2.5">
          <LockKeyhole className="mt-0.5 h-4 w-4 shrink-0 text-emerald-300" aria-hidden />
          <div className="min-w-0 flex-1">
            {title}
            {purpose && <div className="text-caption text-white/65">{purpose}</div>}
            {status}
          </div>
        </div>
        {children}
        {error && <p role="alert" className="rounded-lg bg-red-500/10 px-3 py-2 text-caption text-red-300 [overflow-wrap:anywhere]">{error}</p>}
      </div>
    </div>
  );
}

export function SecretInput({ id, label, placeholder, value, onChange }: {
  id: string;
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <>
      <label htmlFor={id} className="sr-only">{label}</label>
      <input
        id={id}
        type="password"
        autoComplete="new-password"
        spellCheck={false}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="min-h-[44px] w-full rounded-lg border border-white/10 bg-black/30 px-3 text-body text-white placeholder:text-white/35 focus:border-emerald-300/50 focus:outline-none"
      />
    </>
  );
}

export function SecretSaveButton({ disabled, saving, children }: { disabled: boolean; saving: boolean; children: React.ReactNode }) {
  return (
    <button
      type="submit"
      disabled={disabled || saving}
      className="ml-auto inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-emerald-500/80 px-4 text-body font-medium text-white disabled:opacity-50"
    >
      {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />} {children}
    </button>
  );
}
