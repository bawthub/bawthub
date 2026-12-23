"use client";

import {
  AudioLines,
  CheckCircle2,
  Download,
  Loader2,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  Square,
  Volume2,
  WandSparkles,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Textarea } from "@/lib/ui";
import { compareProviders, providerLabel } from "@/lib/ttsProviders";

const MAX_TEXT_LENGTH = 4_000;

const SAMPLE_TEXTS = [
  {
    label: "Conversation",
    text: "Hey there. I wanted to check in and see how your day is going. No rush — take your time.",
  },
  {
    label: "Pacing",
    text: "First, breathe in. Pause for a moment... and then let the next thought arrive naturally.",
  },
  {
    label: "Numbers",
    text: "Your appointment is at 2:45 PM on August 21st. The total is $1,248.50.",
  },
] as const;

type CatalogVoice = {
  id: string;
  name: string | null;
  provider: string;
  description: string | null;
  extras?: Record<string, string | number | boolean | null>;
};

type GeneratedAudio = {
  url: string;
  filename: string;
  bytes: number;
  voice: CatalogVoice;
};

type Props = {
  backendServerUrl: string;
  selectedVoiceId: string;
  onSelectedVoiceIdChange: (voiceId: string) => void;
  /** Saved Playback `chat_output_gain`; the studio slider starts from it. */
  savedOutputGain: number;
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function voiceLabel(voice: CatalogVoice): string {
  return voice.name?.trim() || voice.id;
}

function wavFilename(voice: CatalogVoice): string {
  const stem = voiceLabel(voice)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `tts-${stem || "voice"}.wav`;
}

async function responseError(response: Response): Promise<string> {
  const payload = await response.json().catch(() => null) as { detail?: unknown } | null;
  if (typeof payload?.detail === "string") return payload.detail;
  return `Synthesis failed (${response.status})`;
}

export default function TtsPlayground({
  backendServerUrl,
  selectedVoiceId,
  onSelectedVoiceIdChange,
  savedOutputGain,
}: Props) {
  const [voices, setVoices] = useState<CatalogVoice[]>([]);
  const [voicesLoading, setVoicesLoading] = useState(true);
  const [voicesError, setVoicesError] = useState<string | null>(null);
  const [catalogWarning, setCatalogWarning] = useState<string | null>(null);
  const [voiceSearch, setVoiceSearch] = useState("");
  const [providerFilter, setProviderFilter] = useState("all");
  const [text, setText] = useState("");
  // Follows the saved chat gain until the user moves the slider (TASK-946).
  const [gainOverride, setGainOverride] = useState<number | null>(null);
  const outputGain = gainOverride ?? savedOutputGain;
  const [generating, setGenerating] = useState(false);
  const [generationError, setGenerationError] = useState<string | null>(null);
  const [audio, setAudio] = useState<GeneratedAudio | null>(null);
  const [duration, setDuration] = useState<number | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const requestRef = useRef<AbortController | null>(null);
  const selectedVoiceIdRef = useRef(selectedVoiceId);

  useEffect(() => {
    selectedVoiceIdRef.current = selectedVoiceId;
  }, [selectedVoiceId]);

  const clearAudio = useCallback(() => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.removeAttribute("src");
      audioRef.current.load();
    }
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
    setAudio(null);
    setDuration(null);
  }, []);

  const loadVoices = useCallback(async () => {
    if (!backendServerUrl) return;
    setVoicesLoading(true);
    setVoicesError(null);
    setCatalogWarning(null);
    try {
      const response = await fetch(
        `${backendServerUrl}/v1/tts/voices?all=true&only_available=true`,
        { cache: "no-store" },
      );
      if (!response.ok) throw new Error(`Voice catalog failed (${response.status})`);
      const payload = await response.json() as { voices?: CatalogVoice[]; catalog_errors?: Record<string, string> };
      const failed = Object.entries(payload.catalog_errors ?? {});
      if (failed.length) setCatalogWarning(`Partial voice catalog: ${failed.map(([provider, detail]) => `${provider}: ${detail}`).join("; ")}`);
      // Preserve registry/provider order so its configured default remains the
      // first useful choice (Moshi/Mira today), rather than alphabetically
      // promoting an arbitrary cloud voice.
      const next = payload.voices ?? [];
      setVoices(next);
      const current = selectedVoiceIdRef.current;
      if (!failed.length && (!current || !next.some((voice) => voice.id === current)) && next[0]) {
        onSelectedVoiceIdChange(next[0].id);
      }
    } catch (error) {
      setVoicesError(error instanceof Error ? error.message : "Could not load voices");
    } finally {
      setVoicesLoading(false);
    }
  }, [backendServerUrl, onSelectedVoiceIdChange]);

  useEffect(() => {
    queueMicrotask(() => void loadVoices());
  }, [loadVoices]);

  useEffect(() => () => {
    requestRef.current?.abort();
    if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
  }, []);

  const providers = useMemo(
    () => Array.from(new Set(voices.map((voice) => voice.provider))).sort(compareProviders),
    [voices],
  );

  const filteredVoices = useMemo(() => {
    const query = voiceSearch.trim().toLowerCase();
    return voices.filter((voice) => {
      if (providerFilter !== "all" && voice.provider !== providerFilter) return false;
      if (!query) return true;
      const haystack = [
        voice.id,
        voice.name,
        voice.provider,
        voice.description,
        voice.extras?.locale,
        voice.extras?.gender,
      ].filter(Boolean).join(" ").toLowerCase();
      return haystack.includes(query);
    });
  }, [providerFilter, voiceSearch, voices]);

  const groupedVoices = useMemo(() => {
    const groups = new Map<string, CatalogVoice[]>();
    for (const voice of filteredVoices) {
      const group = groups.get(voice.provider) ?? [];
      group.push(voice);
      groups.set(voice.provider, group);
    }
    // Chip order, not catalog order: otherwise Pocket sits under ~1k Azure voices.
    return Array.from(groups.entries()).sort(([a], [b]) => compareProviders(a, b));
  }, [filteredVoices]);

  const selectedVoice = useMemo(
    () => voices.find((voice) => voice.id === selectedVoiceId) ?? null,
    [selectedVoiceId, voices],
  );

  const characterCount = text.length;
  const estimatedSeconds = Math.max(1, Math.round(characterCount / 14));
  const canGenerate = Boolean(selectedVoice && text.trim() && !generating);

  const cancelGeneration = useCallback(() => {
    requestRef.current?.abort();
    requestRef.current = null;
    setGenerating(false);
  }, []);

  const generate = useCallback(async () => {
    const cleanText = text.trim();
    const voice = voices.find((candidate) => candidate.id === selectedVoiceId);
    if (!backendServerUrl || !voice || !cleanText || generating) return;

    clearAudio();
    setGenerationError(null);
    setGenerating(true);
    const controller = new AbortController();
    requestRef.current = controller;

    try {
      const response = await fetch(`${backendServerUrl}/v1/tts/preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          voice: voice.id,
          text: cleanText,
          output_gain: outputGain,
        }),
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(await responseError(response));

      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      audioUrlRef.current = url;
      setAudio({ url, filename: wavFilename(voice), bytes: blob.size, voice });

      window.requestAnimationFrame(() => {
        const player = audioRef.current;
        if (!player) return;
        player.src = url;
        player.load();
        void player.play().catch(() => {
          // Autoplay can be blocked by browser policy; native controls remain ready.
        });
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      setGenerationError(error instanceof Error ? error.message : "Could not synthesize audio");
    } finally {
      // A cancelled request may finish after the user starts another one.
      // Only the request that still owns the slot may clear its loading state.
      if (requestRef.current === controller) {
        requestRef.current = null;
        setGenerating(false);
      }
    }
  }, [
    backendServerUrl,
    clearAudio,
    generating,
    outputGain,
    selectedVoiceId,
    text,
    voices,
  ]);

  return (
    <section
      id="tts-playground"
      className="relative overflow-hidden rounded-2xl border border-cyan-300/20 bg-slate-950/72 shadow-[0_18px_60px_rgba(2,6,23,0.34)]"
      aria-labelledby="tts-playground-title"
    >
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_14%_0%,rgba(34,211,238,0.13),transparent_32%),radial-gradient(circle_at_92%_10%,rgba(16,185,129,0.09),transparent_28%)]" />
      <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-cyan-200/55 to-transparent" />

      <div className="relative border-b border-white/8 px-4 py-4 sm:px-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex min-w-0 items-start gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-cyan-300/25 bg-cyan-400/10 text-cyan-100 shadow-[inset_0_1px_0_rgba(255,255,255,0.1)]">
              <AudioLines className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 id="tts-playground-title" className="text-reading font-semibold text-white">
                  Speech Studio
                </h2>
                <span className="rounded-full border border-emerald-300/25 bg-emerald-400/10 px-2 py-0.5 text-caption font-medium uppercase tracking-[0.16em] text-emerald-100/90">
                  WAV output
                </span>
              </div>
              <p className="mt-1 max-w-2xl text-body leading-5 text-white/58">
                Write the line, choose its voice, then listen or keep the finished file.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 text-caption text-white/42 sm:pt-1">
            <Sparkles className="h-3.5 w-3.5 text-cyan-200/70" />
            Uses the live synthesis pipeline
          </div>
        </div>
      </div>

      <div className="relative grid grid-cols-1 lg:grid-cols-[minmax(0,1.45fr)_minmax(280px,0.75fr)]">
        <div className="border-b border-white/8 p-4 sm:p-5 lg:border-b-0 lg:border-r">
          <div className="mb-2 flex items-end justify-between gap-3">
            <label htmlFor="tts-studio-text" className="text-body font-medium text-white/90">
              Script
            </label>
            <span className={`font-mono text-caption tabular-nums ${characterCount >= MAX_TEXT_LENGTH ? "text-amber-200" : "text-white/40"}`}>
              {characterCount.toLocaleString()} / {MAX_TEXT_LENGTH.toLocaleString()}
            </span>
          </div>
          <Textarea
            id="tts-studio-text"
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              setGenerationError(null);
            }}
            maxLength={MAX_TEXT_LENGTH}
            minRows={7}
            maxRows={13}
            autoGrow
            placeholder="Type or paste the words you want spoken…"
            className="!min-h-44 !rounded-xl !border-white/12 !bg-black/25 !px-4 !py-3 !text-reading !leading-6 shadow-inner placeholder:!text-white/25 focus:!border-cyan-300/45"
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                if (canGenerate) void generate();
              }
            }}
          />

          <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-wrap items-center gap-1.5" aria-label="Sample scripts">
              <span className="mr-0.5 text-caption text-white/38">Try:</span>
              {SAMPLE_TEXTS.map((sample) => (
                <button
                  key={sample.label}
                  type="button"
                  onClick={() => {
                    setText(sample.text);
                    setGenerationError(null);
                  }}
                  className="min-h-11 rounded-lg border border-white/10 bg-white/5 px-3 text-caption text-white/62 transition hover:border-white/18 hover:bg-white/9 hover:text-white/85 focus:outline-none focus:ring-2 focus:ring-cyan-400/35"
                >
                  {sample.label}
                </button>
              ))}
            </div>
            <span className="text-caption text-white/38">
              {characterCount > 0 ? `About ${estimatedSeconds}s of speech` : "Ctrl/⌘ + Enter to generate"}
            </span>
          </div>
        </div>

        <div className="p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="tts-studio-voice" className="text-body font-medium text-white/90">
              Voice
            </label>
            <button
              type="button"
              onClick={() => void loadVoices()}
              disabled={voicesLoading}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 text-caption text-white/55 transition hover:bg-white/9 hover:text-white/80 focus:outline-none focus:ring-2 focus:ring-cyan-400/35 disabled:cursor-not-allowed disabled:opacity-45"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${voicesLoading ? "animate-spin" : ""}`} />
              Refresh
            </button>
          </div>

          <div className="relative mt-2">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-white/30" />
            <input
              type="search"
              value={voiceSearch}
              onChange={(event) => setVoiceSearch(event.target.value)}
              placeholder="Search name, ID, or locale"
              className="min-h-11 w-full rounded-xl border border-white/12 bg-black/25 py-2 pl-10 pr-3 text-body text-white placeholder:text-white/28 focus:border-cyan-300/45 focus:outline-none focus:ring-2 focus:ring-cyan-400/20"
              aria-label="Filter voices"
            />
          </div>

          {providers.length > 1 ? (
            <div className="mt-2 flex flex-wrap gap-1.5 pb-1" aria-label="Filter by provider">
              {["all", ...providers].map((provider) => (
                <button
                  key={provider}
                  type="button"
                  onClick={() => setProviderFilter(provider)}
                  className={`min-h-11 shrink-0 rounded-lg border px-3 text-caption font-medium transition focus:outline-none focus:ring-2 focus:ring-cyan-400/35 ${
                    providerFilter === provider
                      ? "border-cyan-300/35 bg-cyan-400/12 text-cyan-100"
                      : "border-white/8 bg-white/4 text-white/48 hover:bg-white/8 hover:text-white/75"
                  }`}
                >
                  {provider === "all" ? "All voices" : providerLabel(provider)}
                </button>
              ))}
            </div>
          ) : null}

          <select
            id="tts-studio-voice"
            value={selectedVoiceId}
            onChange={(event) => {
              onSelectedVoiceIdChange(event.target.value);
              setGenerationError(null);
            }}
            disabled={voicesLoading || voices.length === 0}
            className="mt-2 min-h-12 w-full rounded-xl border border-white/12 bg-slate-950/90 px-3 py-2 text-body text-white focus:border-cyan-300/50 focus:outline-none focus:ring-2 focus:ring-cyan-400/20 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {!selectedVoiceId ? <option value="">Select a voice…</option> : null}
            {selectedVoiceId && !selectedVoice ? (
              <option value={selectedVoiceId}>{selectedVoiceId}{voices.length > 0 && " (not listed)"}</option>
            ) : null}
            {selectedVoice && !filteredVoices.some((voice) => voice.id === selectedVoice.id) ? (
              <option value={selectedVoice.id}>{voiceLabel(selectedVoice)} — current selection</option>
            ) : null}
            {groupedVoices.map(([provider, entries]) => (
              <optgroup key={provider} label={providerLabel(provider)}>
                {entries.map((voice) => (
                  <option key={`${voice.provider}:${voice.id}`} value={voice.id}>
                    {voiceLabel(voice)}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>

          <div className="mt-3 rounded-xl border border-cyan-300/14 bg-cyan-400/5 p-3">
            <div className="flex items-center justify-between gap-3">
              <label htmlFor="tts-studio-output-gain" className="inline-flex items-center gap-2 text-body font-medium text-white/82">
                <Volume2 className="h-4 w-4 text-cyan-200/75" />
                Output volume
              </label>
              <span className="rounded-md border border-cyan-300/20 bg-cyan-400/8 px-2 py-1 font-mono text-caption tabular-nums text-cyan-100">
                {outputGain.toFixed(2)}×
              </span>
            </div>
            <input
              id="tts-studio-output-gain"
              type="range"
              min={0.5}
              max={4}
              step={0.05}
              value={outputGain}
              onChange={(event) => setGainOverride(Number(event.target.value))}
              className="mt-3 w-full accent-cyan-300"
            />
            <div className="mt-1 flex items-center justify-between text-caption text-white/36">
              <span>0.5×</span>
              {gainOverride === null ? (
                <span>Chat gain · baked into WAV</span>
              ) : (
                <button type="button" onClick={() => setGainOverride(null)}
                  className="underline decoration-white/20 hover:text-white/70">
                  Use chat gain {savedOutputGain.toFixed(2)}×
                </button>
              )}
              <span>4×</span>
            </div>
          </div>

          {catalogWarning && !voicesLoading ? (
            <div role="status" className="mt-3 rounded-xl border border-amber-300/25 bg-amber-400/8 px-3 py-3 text-body text-amber-100">
              {catalogWarning}
            </div>
          ) : null}

          {voicesLoading ? (
            <div className="mt-3 flex items-center gap-2 rounded-xl border border-white/8 bg-white/4 px-3 py-3 text-caption text-white/50">
              <Loader2 className="h-4 w-4 animate-spin text-cyan-200/70" />
              Loading available voices…
            </div>
          ) : voicesError ? (
            <div className="mt-3 rounded-xl border border-rose-300/25 bg-rose-400/8 px-3 py-3 text-caption text-rose-100">
              {voicesError}
            </div>
          ) : selectedVoice ? (
            <div className="mt-3 rounded-xl border border-white/8 bg-white/4 p-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-body font-medium text-white/88">{voiceLabel(selectedVoice)}</p>
                  <p className="mt-0.5 truncate font-mono text-caption text-white/35">{selectedVoice.id}</p>
                </div>
                <span className="shrink-0 rounded-md border border-white/10 bg-black/20 px-2 py-1 text-caption uppercase tracking-wider text-white/52">
                  {providerLabel(selectedVoice.provider)}
                </span>
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {selectedVoice.extras?.locale ? (
                  <span className="rounded-md bg-white/7 px-2 py-1 text-caption text-white/52">{String(selectedVoice.extras.locale)}</span>
                ) : null}
                {selectedVoice.extras?.gender ? (
                  <span className="rounded-md bg-white/7 px-2 py-1 text-caption text-white/52">{String(selectedVoice.extras.gender)}</span>
                ) : null}
                {selectedVoice.description ? (
                  <span className="line-clamp-1 rounded-md bg-white/7 px-2 py-1 text-caption text-white/52">{selectedVoice.description}</span>
                ) : null}
              </div>
            </div>
          ) : (
            <p className="mt-3 text-caption text-white/38">
              {filteredVoices.length === 0 ? "No voices match those filters." : "Choose a voice to continue."}
            </p>
          )}
        </div>
      </div>

      <div className="relative border-t border-white/8 bg-black/18 p-4 sm:p-5">
        {generationError ? (
          <div className="mb-3 flex items-start gap-2 rounded-xl border border-rose-300/25 bg-rose-400/8 px-3 py-2.5 text-body text-rose-100" role="alert">
            <span className="mt-0.5 h-2 w-2 shrink-0 rounded-full bg-rose-300" />
            <span>{generationError}</span>
          </div>
        ) : null}

        <div className="flex flex-col gap-3 xl:flex-row xl:items-center">
          <div className="min-w-0 flex-1">
            <audio
              ref={audioRef}
              controls
              preload="metadata"
              onLoadedMetadata={(event) => setDuration(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : null)}
              className={`h-11 w-full max-w-2xl transition-opacity ${audio ? "opacity-100" : "pointer-events-none opacity-25"}`}
              aria-label="Generated speech playback"
            />
            <div className="mt-1.5 flex min-h-4 flex-wrap items-center gap-x-2 gap-y-1 text-caption text-white/38" aria-live="polite">
              {generating ? (
                <>
                  <span className="inline-flex items-center gap-1.5 text-cyan-100/80">
                    <span className="flex h-3 items-end gap-0.5" aria-hidden="true">
                      {[5, 10, 7, 12, 8].map((height, index) => (
                        <span key={index} className="w-0.5 animate-pulse rounded-full bg-cyan-300/80" style={{ height, animationDelay: `${index * 90}ms` }} />
                      ))}
                    </span>
                    Rendering speech…
                  </span>
                  <span>Longer scripts can take a moment.</span>
                </>
              ) : audio ? (
                <>
                  <span className="inline-flex items-center gap-1 text-emerald-200/80">
                    <CheckCircle2 className="h-3.5 w-3.5" /> Ready
                  </span>
                  <span>{voiceLabel(audio.voice)}</span>
                  <span>{formatBytes(audio.bytes)}</span>
                  {duration != null ? <span>{duration.toFixed(1)}s</span> : null}
                </>
              ) : (
                <span>Your generated WAV will appear here with full playback controls.</span>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:flex xl:shrink-0">
            {generating ? (
              <button
                type="button"
                onClick={cancelGeneration}
                className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-white/14 bg-white/7 px-4 text-body font-medium text-white/78 transition hover:bg-white/12 focus:outline-none focus:ring-2 focus:ring-white/25"
              >
                <Square className="h-4 w-4" />
                Cancel
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void generate()}
                disabled={!canGenerate}
                className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-cyan-200/35 bg-cyan-400/16 px-4 text-body font-semibold text-cyan-50 shadow-[0_8px_28px_rgba(6,182,212,0.12)] transition hover:bg-cyan-400/23 focus:outline-none focus:ring-2 focus:ring-cyan-300/35 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {audio ? <WandSparkles className="h-4 w-4" /> : <Play className="h-4 w-4 fill-current" />}
                {audio ? "Generate again" : "Generate & play"}
              </button>
            )}
            <a
              href={audio?.url}
              download={audio?.filename}
              aria-disabled={!audio}
              onClick={(event) => {
                if (!audio) event.preventDefault();
              }}
              className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border px-4 text-body font-medium transition focus:outline-none focus:ring-2 focus:ring-emerald-300/30 ${
                audio
                  ? "border-emerald-300/30 bg-emerald-400/12 text-emerald-50 hover:bg-emerald-400/20"
                  : "cursor-not-allowed border-white/8 bg-white/4 text-white/25"
              }`}
            >
              <Download className="h-4 w-4" />
              Download WAV
            </a>
          </div>
        </div>
      </div>
    </section>
  );
}
