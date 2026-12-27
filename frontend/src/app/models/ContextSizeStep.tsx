"use client";

import clsx from "clsx";
import { Check } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { inputClass } from "./AddModelShell";
import { sizeLabel } from "./ollamaContext";

/** What a model gets when nobody says how much it holds; llm-bawt falls back to the same number. */
export const DEFAULT_CONTEXT_SIZE = 128_000;
const SIZES = [DEFAULT_CONTEXT_SIZE, 200_000, 1_000_000];

/** One size in a row of them, with an optional line under it. */
export function SizeChoice({ selected, disabled, onPick, label, children }: {
  selected: boolean;
  disabled: boolean;
  onPick: () => void;
  label: ReactNode;
  children?: ReactNode;
}) {
  return (
    <button type="button" role="radio" aria-checked={selected} disabled={disabled} onClick={onPick}
      className={clsx("flex items-center gap-2.5 rounded-xl border px-3 text-left transition focus-visible:outline-2 focus-visible:outline-cyan-300", children ? "min-h-[58px]" : "min-h-11",
        selected ? "border-cyan-300/35 bg-cyan-400/10 ring-1 ring-inset ring-cyan-300/10" : "border-white/10 bg-white/[0.03] hover:bg-white/[0.06]")}>
      <span className="min-w-0 flex-1">
        <span className="block text-body font-medium text-white/85">{label}</span>
        {children}
      </span>
      {selected ? <Check className="h-4 w-4 shrink-0 text-cyan-300" /> : null}
    </button>
  );
}

/**
 * Asked only when the provider doesn't say how much a model holds (TASK-4234).
 * Give it a `key` per model.
 */
export function ContextSizeStep({ heading, provider, value, disabled, onChange }: {
  heading: string;
  provider: string;
  /** Tokens as typed; empty until Other has a number. */
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const [other, setOther] = useState(!SIZES.includes(Number(value)));
  const step = useRef<HTMLDivElement>(null);
  // Focusing Other's field shows only the field; bring the advice under it into view too.
  useEffect(() => { if (other) step.current?.scrollIntoView({ block: "nearest" }); }, [other]);
  return (
    <div ref={step} className="mt-5 scroll-mb-4 border-t border-white/[0.08] pt-5">
      <p className="text-caption font-medium uppercase tracking-[0.14em] text-white/35">{heading}</p>
      <p className="mt-1 text-body text-white/65">How much of a conversation the model can hold at once. {provider} doesn&apos;t say for this model.</p>
      <div role="radiogroup" aria-label="Context size" className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {SIZES.map((tokens) => <SizeChoice key={tokens} label={sizeLabel(tokens)} selected={!other && Number(value) === tokens} disabled={disabled}
          onPick={() => { setOther(false); onChange(String(tokens)); }} />)}
        <SizeChoice label="Other" selected={other} disabled={disabled} onPick={() => { if (!other) onChange(""); setOther(true); }} />
      </div>
      {other ? <label className="mt-3 block"><span className="text-caption text-white/60">Size in tokens</span>
        <input type="number" min="1" step="1" inputMode="numeric" autoFocus={value === ""} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)} placeholder="e.g. 256000" className={inputClass(true)} /></label> : null}
      <p className="mt-3 text-body leading-6 text-white/65">Not sure? Keep 128K. If the model can hold more, BawtHub just shortens long chats sooner than it has to.</p>
    </div>
  );
}
