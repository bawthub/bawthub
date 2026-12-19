"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { CheckCircle2, ExternalLink, Loader2, Play, Square } from "lucide-react";
import { Button } from "@/lib/ui";
import {
  HF_JOIN_URL, HF_LOGIN_URL, HF_NEW_TOKEN_URL, POCKET_TERMS_URL, TOKEN_MESSAGES,
  downloadPercent, fetchAlbaPreview, formatBytes, normalizeToken, removeCloningToken, saveCloningToken,
  type CloningStatus, type TokenResult,
} from "./cloningApi";

const link = "inline-flex items-center gap-1 underline decoration-white/40 underline-offset-2 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300";

function Ext({ href, children }: { href: string; children: React.ReactNode }) {
  return <a href={href} target="_blank" rel="noreferrer" className={link}>{children}<ExternalLink aria-hidden className="h-3.5 w-3.5" /></a>;
}

/**
 * TASK-2664: turn on Pocket voice cloning with the owner's Hugging Face token,
 * in the Google sign-in guide's style. Used by Setup and Settings → Voice.
 * `variant="settings"` adds replace and remove once a token is saved.
 */
export function VoiceCloningGuide({ status, onChanged, variant, voicePicker }: {
  status: CloningStatus;
  onChanged: () => void;
  variant: "setup" | "settings";
  /** TASK-3564: shown instead of the Alba preview once cloning is on (Setup's default-voice pick). */
  voicePicker?: React.ReactNode;
}) {
  const [replacing, setReplacing] = useState(false);
  const hasToken = status.token_present;
  // A failed download keeps the token; pasting it again retries the switch.
  const retrying = hasToken && status.download.state === "error";
  // Cloning already running without a saved token (weights cached, or a
  // deployment-provided token): nothing for the owner to paste.
  const cloningOn = hasToken || status.cloning_available;
  const showForm = !cloningOn || replacing || retrying;

  return (
    <div data-voice-cloning="" className="space-y-4 text-reading text-[var(--text-secondary)]">
      {cloningOn && <CloningProgress status={status} voicePicker={voicePicker} />}
      {hasToken && variant === "settings" && !replacing && (
        <TokenActions onReplace={() => setReplacing(true)} onRemoved={onChanged} />
      )}
      {showForm && (
        <>
          {retrying && !replacing && <p>Paste your token again (or a new one) to retry the download.</p>}
          {replacing && <p>Paste a new token below. Your current token stays in use unless the new one checks out.</p>}
          {!replacing && !retrying && (
            <p>
              Voice cloning lets your bots speak in a voice copied from a short recording. It uses Kyutai&apos;s Pocket model,
              which Hugging Face only lets you download after you accept Kyutai&apos;s terms. It takes about two minutes:
            </p>
          )}
          <ol className="list-decimal space-y-3 pl-6">
            <li>
              <Ext href={HF_JOIN_URL}>Create a free Hugging Face account</Ext>, or <Ext href={HF_LOGIN_URL}>sign in</Ext> if you have one.
            </li>
            <li>
              Open <Ext href={POCKET_TERMS_URL}>kyutai/pocket-tts</Ext>, then choose <strong>Agree and access repository</strong> to accept Kyutai&apos;s terms.
            </li>
            <li>
              <Ext href={HF_NEW_TOKEN_URL}>Create an access token</Ext>. Choose the <strong>Read</strong> type, give it a name like
              &quot;BawtHub&quot;, and choose <strong>Create token</strong>. Copy it; it starts with <code>hf_</code>.
            </li>
            <li>Paste it here. BawtHub checks it with Hugging Face before saving anything.</li>
          </ol>
          <TokenForm onSaved={() => { setReplacing(false); onChanged(); }} onCancel={replacing ? () => setReplacing(false) : undefined} />
          <p className="text-caption text-white/55">
            The token is stored privately on this computer, readable only by the voice service. It isn&apos;t kept in your browser or shown again.
          </p>
        </>
      )}
    </div>
  );
}

function TokenForm({ onSaved, onCancel }: { onSaved: () => void; onCancel?: () => void }) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Exclude<TokenResult, "ok"> | "format" | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const token = normalizeToken(value);
    if (!token) { setResult("format"); return; }
    setBusy(true);
    setResult(null);
    const outcome = await saveCloningToken(token);
    setBusy(false);
    // Clear the field either way: a rejected token shouldn't linger on screen.
    setValue("");
    if (outcome === "ok") { onSaved(); return; }
    setResult(outcome);
  };

  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-2" autoComplete="off">
      <label className="block space-y-1 text-body text-white/80">
        <span>Hugging Face token</span>
        <input
          type="password" name="hf-token" value={value} autoComplete="off" spellCheck={false} placeholder="hf_…"
          onChange={(e) => { setValue(e.target.value); setResult(null); }}
          aria-invalid={result !== null} aria-describedby={result ? "voice-cloning-token-error" : undefined}
          className="min-h-11 w-full rounded-md border border-white/15 bg-black/25 px-3 font-mono text-body text-white focus:border-cyan-300/60 focus:outline-none"
        />
      </label>
      {result && (
        <p id="voice-cloning-token-error" role="alert" data-token-error={result} className="text-body text-rose-200">
          {result === "format" ? "That doesn't look like a Hugging Face token. It starts with hf_ and is about 37 characters long."
            : TOKEN_MESSAGES[result]}
          {result === "terms_not_accepted" && <> <Ext href={POCKET_TERMS_URL}>Open Kyutai&apos;s terms</Ext>, accept them, then check again.</>}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" disabled={busy || !value.trim()}>
          {busy ? <><Loader2 className="h-4 w-4 animate-spin" /> Checking with Hugging Face…</> : "Check and turn on cloning"}
        </Button>
        {onCancel && <Button type="button" variant="ghost" onClick={onCancel} disabled={busy}>Cancel</Button>}
      </div>
    </form>
  );
}

function CloningProgress({ status, voicePicker }: { status: CloningStatus; voicePicker?: React.ReactNode }) {
  const { download } = status;
  if (download.state === "error") {
    return (
      <p role="alert" className="text-body text-rose-200">
        The voice-cloning model couldn&apos;t download{download.error ? `: ${download.error.replace(/\.$/, "")}.` : "."} Paste the token again to retry.
      </p>
    );
  }
  if (download.state !== "ready" || !status.alba_ready) {
    const pct = downloadPercent(download);
    return (
      <div role="status" className="space-y-2">
        <p className="flex items-center gap-2 text-body text-white/85">
          <Loader2 className="h-4 w-4 animate-spin" />
          {download.state === "ready" ? "Preparing the Alba voice…" : "Downloading the voice-cloning model…"}
        </p>
        {download.state !== "ready" && (
          <>
            <div className="h-2 w-full overflow-hidden rounded-full bg-white/10" aria-hidden>
              <div className={`h-full rounded-full bg-cyan-400/80 ${pct === null ? "w-1/3 animate-pulse" : ""}`} style={pct === null ? undefined : { width: `${pct}%` }} />
            </div>
            <p className="text-caption text-white/55">
              {formatBytes(download.bytes)}{download.total ? ` of ${formatBytes(download.total)}` : ""}{pct !== null ? ` (${pct}%)` : ""}. You can leave this page; it keeps going.
            </p>
          </>
        )}
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <p className="flex items-center gap-2 text-body text-emerald-200"><CheckCircle2 className="h-4 w-4" /> Voice cloning is on.</p>
      {voicePicker ?? <AlbaPreview />}
      <p>You can now copy a voice from a recording: in any chat, open the voice menu and choose <strong>Add voice → Pocket clones</strong>.</p>
    </div>
  );
}

function AlbaPreview() {
  const [state, setState] = useState<"idle" | "loading" | "playing" | "error">("idle");
  const audio = useRef<HTMLAudioElement | null>(null);
  const abort = useRef<AbortController | null>(null);
  const url = useRef<string | null>(null);

  const stop = () => {
    abort.current?.abort();
    audio.current?.pause();
    if (url.current) URL.revokeObjectURL(url.current);
    abort.current = null; audio.current = null; url.current = null;
  };
  useEffect(() => stop, []);

  const play = async () => {
    stop();
    const controller = new AbortController();
    abort.current = controller;
    setState("loading");
    try {
      const blob = await fetchAlbaPreview(controller.signal);
      if (controller.signal.aborted) return;
      url.current = URL.createObjectURL(blob);
      const el = new Audio(url.current);
      audio.current = el;
      el.onended = () => { stop(); setState("idle"); };
      await el.play();
      setState("playing");
    } catch {
      if (!controller.signal.aborted) { stop(); setState("error"); }
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-3">
      {state === "playing" ? (
        <Button type="button" variant="secondary" onClick={() => { stop(); setState("idle"); }}><Square className="h-4 w-4" /> Stop</Button>
      ) : (
        <Button type="button" variant="secondary" onClick={() => void play()} disabled={state === "loading"}>
          {state === "loading" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />} Hear Alba
        </Button>
      )}
      {state === "error" && <span role="alert" className="text-body text-rose-200">The preview couldn&apos;t play. Try again in a moment.</span>}
    </div>
  );
}

function TokenActions({ onReplace, onRemoved }: { onReplace: () => void; onRemoved: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remove = async () => {
    setBusy(true); setError(null);
    try { await removeCloningToken(); setConfirming(false); onRemoved(); }
    catch { setError("The token couldn't be removed. Nothing was changed; try again."); }
    finally { setBusy(false); }
  };
  return (
    <div className="space-y-2 border-t border-white/10 pt-3">
      {confirming ? (
        <>
          <p>Remove the token? Pocket goes back to its built-in voices only, and you can&apos;t copy new voices until you turn cloning on again.</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="danger" onClick={() => void remove()} disabled={busy}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null} Remove token</Button>
            <Button type="button" variant="ghost" onClick={() => setConfirming(false)} disabled={busy}>Keep it</Button>
          </div>
        </>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="secondary" onClick={onReplace}>Replace token</Button>
          <Button type="button" variant="ghost" onClick={() => setConfirming(true)}>Remove token</Button>
        </div>
      )}
      {error && <p role="alert" className="text-body text-rose-200">{error}</p>}
    </div>
  );
}
