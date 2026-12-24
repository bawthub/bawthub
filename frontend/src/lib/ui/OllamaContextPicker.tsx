"use client";

import clsx from "clsx";
import { Check, Loader2 } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { checkSizes, sizeChoices, sizeLabel, trySize, withSize, type SizeCheck, type SizeOption } from "./ollamaContext";

/** Long enough to click past a model without loading it on the server. */
const SETTLE_MS = 600;

function detail(option: SizeOption, checking: boolean, gpuKnown: boolean): string {
  const memory = option.bytes === null ? null : `about ${Math.round(option.bytes / 1e9)} GB`;
  if (option.fit === "none") return "Couldn't load at this size";
  if (option.fit === "slow") return gpuKnown ? "Too big for your GPU" : "Much slower at this size";
  if (option.fit === "cpu") return memory ? `No GPU · uses ${memory}` : "Runs without a GPU";
  if (memory) return `Uses ${memory}`;
  if (option.fit) return gpuKnown ? "Fits on your GPU" : "Runs at this size";
  return checking ? "Checking…" : "Not checked";
}

/**
 * Pick how much context an Ollama model gets (TASK-3744). Loads the model on its
 * server to find what fits, then picks the largest that does unless the user chose.
 * When none fits or the check fails, the choice is left to the user.
 * Give it a `key` per model and server.
 */
export function OllamaContextPicker({ access, model, maximum, fallback, value, onChange, saving, heading }: {
  access: string;
  model: string;
  maximum: number;
  /** Also offered when the check fails: what the server gives the model today. */
  fallback: number;
  value: number | null;
  onChange: (tokens: number) => void;
  saving: boolean;
  heading: string;
}) {
  const [check, setCheck] = useState<SizeCheck | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const checking = !check && !failed;

  const settle = useEffectEvent((tokens: number) => { if (value === null) onChange(tokens); });
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      checkSizes(maximum, (tokens) => trySize(access, model, tokens, controller.signal))
        .then((result) => {
          if (controller.signal.aborted) return;
          setCheck(result);
          if (result.recommended !== null) settle(result.recommended);
        })
        .catch((reason: Error) => { if (!controller.signal.aborted) setFailed(reason.message); });
    }, SETTLE_MS);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [access, model, maximum, round]);

  const untried = sizeChoices(maximum).map((tokens): SizeOption => ({ tokens, fit: null, bytes: null }));
  const offered = check?.options ?? (failed ? withSize(untried, Math.min(fallback, maximum)) : untried);
  const options = withSize(offered, value);
  const chosen = options.find((option) => option.tokens === value)?.fit;
  const gpuKnown = check?.gpuKnown ?? true;
  const usesGpu = check?.options.some((option) => option.fit === "gpu") ?? false;
  const withoutGpu = !usesGpu && (check?.options.some((option) => option.fit === "cpu") ?? false);
  /** The GPU runs a smaller size, but not this one. */
  const leavesGpu = usesGpu && chosen === "cpu";
  const nothingFits = check?.recommended === null;
  const nothingLoads = nothingFits && check.options.every((option) => option.fit === "none" || option.fit === null);

  function status(): string {
    if (saving) return `Setting up the ${value ? sizeLabel(value) : ""} version on your Ollama server…`;
    if (checking) return "Checking what fits. Bots using this Ollama server may pause for a moment. Without a GPU this can take a couple of minutes.";
    if (nothingLoads) return "This model couldn't load at any size we checked. Check again, or pick another model.";
    if (chosen === "none") return "The model couldn't load at this size, so bots using it would fail. Pick a smaller size.";
    if (leavesGpu) return "At this size the model runs without your GPU, so replies would be much slower. Pick a smaller size to use the GPU.";
    if (chosen === "slow" && !gpuKnown) return "The model answered much slower at this size. A smaller size will reply sooner.";
    if (chosen === "slow") return "This doesn't fit on your GPU. Part of it would move to regular memory, so replies would be much slower.";
    if (failed) return `Couldn't check what fits: ${failed.replace(/[.\s]*$/, ".")} You can still pick a size.`;
    if (nothingFits) return "None of the sizes we checked fit on your GPU. You can still pick one, but replies would be much slower.";
    if (withoutGpu) return "This Ollama server runs the model without a GPU, so replies are slow at any size. A smaller size uses less memory and answers sooner.";
    return "BawtHub sets this up in Ollama for you. The original model stays as it is, and almost no extra disk is used.";
  }

  return (
    <div className="mt-5 border-t border-white/[0.08] pt-5">
      <p className="text-caption font-medium uppercase tracking-[0.14em] text-white/35">{heading}</p>
      <p className="mt-1 text-body text-white/65">How much of a conversation the model can hold at once. Bigger uses more memory.</p>
      <div role="radiogroup" aria-label="Context size" className="mt-3 grid grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-2">
        {options.map((option) => {
          const selected = option.tokens === value;
          return (
            <button key={option.tokens} type="button" role="radio" aria-checked={selected} disabled={saving} onClick={() => onChange(option.tokens)}
              className={clsx("flex min-h-[58px] items-center gap-2.5 rounded-xl border px-3 text-left transition focus-visible:outline-2 focus-visible:outline-cyan-300",
                selected ? "border-cyan-300/35 bg-cyan-400/10 ring-1 ring-inset ring-cyan-300/10" : "border-white/10 bg-white/[0.03] hover:bg-white/[0.06]")}>
              <span className="min-w-0 flex-1">
                <span className="block text-body font-medium text-white/85">{sizeLabel(option.tokens)}{check?.recommended === option.tokens ? <span className="text-caption text-cyan-100"> · Recommended</span> : null}</span>
                <span className={clsx("block text-caption", option.fit === "none" || option.fit === "slow" || (usesGpu && option.fit === "cpu") ? "text-amber-100" : "text-white/60")}>{detail(option, checking && option.tokens <= 256 * 1024, gpuKnown)}</span>
              </span>
              {selected ? <Check className="h-4 w-4 shrink-0 text-cyan-300" /> : null}
            </button>
          );
        })}
      </div>
      <p role="status" className={clsx("mt-3 flex items-start gap-2 text-body leading-6", !checking && !saving && (failed || nothingFits || chosen === "none" || chosen === "slow" || leavesGpu) ? "text-amber-100" : "text-white/65")}>
        {checking || saving ? <Loader2 className="mt-1 h-4 w-4 shrink-0 animate-spin" /> : null}
        <span>{status()}</span>
      </p>
      {failed || nothingFits ? (
        <button type="button" disabled={saving} onClick={() => { setCheck(null); setFailed(null); setRound(round + 1); }}
          className="mt-2 inline-flex min-h-11 items-center rounded-lg border border-white/10 bg-white/5 px-4 text-body text-white/75 hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-40">Check again</button>
      ) : null}
    </div>
  );
}
