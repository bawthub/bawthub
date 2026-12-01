"use client";

import { useRef, useState, type ChangeEvent } from "react";
import { Loader2, Play, Square } from "lucide-react";
import { PocketConsent } from "@/lib/voiceCatalog/PocketConsent";
import { auditionKey, type AuditionSource } from "@/lib/voiceCatalog/audition";
import type { VoiceAudition } from "@/lib/voiceCatalog/useVoiceAudition";
import type { AddedVoice } from "./useAddVoice";

const LIMIT = 10 * 1024 * 1024;
const input = "min-h-11 w-full rounded-md border border-white/15 bg-black/20 px-3 text-reading text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300";
const button = "min-h-11 rounded-md border border-cyan-300/35 px-3 text-body text-cyan-100 hover:bg-cyan-500/15 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:cursor-not-allowed disabled:opacity-40";

export function pocketUploadError(file: File | null): string | null {
  return !file || !file.size || file.size > LIMIT || !file.name.toLowerCase().endsWith(".wav")
    ? "Choose a nonempty WAV reference up to 10 MiB."
    : null;
}

/** A personal WAV stays in browser memory until registration; cancel stores nothing. */
export default function PocketUploadCard({ audition, line, register, onAdded }: {
  audition: VoiceAudition;
  line: string;
  register: (body: FormData) => Promise<{ id: string }>;
  onAdded: (added: AddedVoice, use: boolean) => Promise<void>;
}) {
  const [file, setFile] = useState<File | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [id, setId] = useState("");
  const [name, setName] = useState("");
  const [sourceLabel, setSourceLabel] = useState("");
  const [consent, setConsent] = useState(false);
  const [previewedKey, setPreviewedKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const source: AuditionSource | null = file ? { kind: "pocket-file", file } : null;
  const key = source ? auditionKey(source) : null;
  const previewed = !!key && previewedKey === key;
  const playing = key === audition.playingKey;
  const loading = key === audition.loadingKey;
  const fileError = file ? pocketUploadError(file) : null;

  const chooseFile = (event: ChangeEvent<HTMLInputElement>) => {
    audition.stop();
    setFile(event.currentTarget.files?.[0] ?? null);
    setPreviewedKey(null);
    setConsent(false);
    setError(null);
  };
  const hear = async () => {
    if (!source || fileError) { setError(fileError ?? pocketUploadError(null)); return; }
    setError(null);
    if (playing || loading) { audition.stop(); return; }
    if (await audition.play(source, line) === "ended") setPreviewedKey(auditionKey(source));
  };
  const save = async (use: boolean) => {
    if (!file || fileError || !previewed || !consent) return;
    setBusy(true);
    setError(null);
    const body = new FormData();
    body.set("voice_id", id.trim());
    body.set("name", name.trim());
    body.set("source_label", sourceLabel.trim());
    body.set("consent_attested", "true");
    body.set("reference", file);
    try {
      const saved = await register(body);
      await onAdded({ provider: "pocket", id: saved.id }, use);
      if (!use) {
        if (fileInput.current) fileInput.current.value = "";
        setFile(null); setId(""); setName(""); setSourceLabel(""); setConsent(false); setPreviewedKey(null);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not add voice");
    } finally { setBusy(false); }
  };

  return (
    <form onSubmit={(event) => { event.preventDefault(); void save(false); }} className="mb-3 space-y-3 rounded-xl border border-cyan-300/20 bg-cyan-500/[0.06] p-3">
      <h3 className="text-body font-semibold">Upload your WAV · Pocket CPU clone</h3>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="text-body text-white/75">Voice ID
          <input className={input} value={id} onChange={(e) => setId(e.target.value)} required pattern="[a-z][a-z0-9_-]{0,63}" maxLength={64} placeholder="my_voice" />
        </label>
        <label className="text-body text-white/75">Display name
          <input className={input} value={name} onChange={(e) => setName(e.target.value)} required maxLength={128} placeholder="My voice" />
        </label>
        <label className="text-body text-white/75">Reference source
          <input className={input} value={sourceLabel} onChange={(e) => setSourceLabel(e.target.value)} required maxLength={256} placeholder="My approved recording" />
        </label>
        <label className="text-body text-white/75">Reference WAV · up to 10 MiB
          <input ref={fileInput} className={`${input} py-2`} type="file" accept="audio/wav,.wav" onChange={chooseFile} required />
        </label>
      </div>
      {fileError && <p role="alert" className="text-body text-rose-200">{fileError}</p>}
      <button type="button" className={button} onClick={() => void hear()} disabled={!file || !!fileError || busy}>
        {loading ? <Loader2 className="mr-1 inline h-4 w-4 animate-spin" /> : playing ? <Square className="mr-1 inline h-4 w-4" /> : <Play className="mr-1 inline h-4 w-4" />}
        {playing || loading ? "Stop" : "Hear real Pocket preview"}
      </button>
      {key === audition.error?.key && <p role="alert" className="text-body text-rose-200">{audition.error.message}</p>}
      <PocketConsent checked={consent} onChange={setConsent} source={file?.name ?? "your WAV"} />
      <p className="text-caption text-white/60">Preview plays in memory; Add saves the reference only after you confirm permission. Wait for preview to finish before adding.</p>
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={button} disabled={!previewed || !consent || busy}>Add clone</button>
        <button type="submit" className={button} disabled={!previewed || !consent || busy} onClick={(e) => {
          if (!e.currentTarget.form?.reportValidity()) return;
          e.preventDefault();
          void save(true);
        }}>Add clone &amp; use</button>
      </div>
      {error && <p role="alert" className="text-body text-rose-200">{error}</p>}
    </form>
  );
}
