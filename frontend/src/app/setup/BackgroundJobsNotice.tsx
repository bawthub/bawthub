import { useState } from "react";
import { providersApi } from "@/app/providers/useProviders";

/** The background job model the server set after saving the key, or null when it could not set one. */
export function backgroundModelFrom(response: unknown): string | null {
  const model = (response as { background_model?: unknown } | null)?.background_model;
  return typeof model === "string" && model ? model : null;
}

/** Subscription-only installs: summaries, titles and recall need an API key or a local model (TASK-3161). */
/** "Use a local model" returns to setup's connections step: /settings is behind FirstRunGate until the first bot exists. */
export function BackgroundJobsNotice({ onAdded, onSkip, onUseLocal, keySavedWithoutModel = false }: {
  onAdded: (backgroundModel: string | null) => void; onSkip: () => void; onUseLocal: () => void; keySavedWithoutModel?: boolean;
}) {
  const [key, setKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const trimmed = key.trim();

  const add = async () => {
    setSaving(true);
    setError(null);
    try {
      const response = await providersApi.setApiKey("openrouter", trimmed);
      setKey("");
      onAdded(backgroundModelFrom(response));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add the key");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-3 rounded-lg border border-amber-300/20 bg-amber-300/5 px-4 py-3 text-body leading-6 text-amber-100/85">
      <p className="font-medium text-amber-50">Summaries, titles and recall need an API key or a local model</p>
      <p>Subscription logins only run chat. These small background jobs need a model of their own: an OpenRouter key or a local model. If you skip, chat still works, but chats get no titles, no summaries and no recall until you add one in Settings.</p>
      <p><span className="font-medium text-amber-50">Local model:</span> free and runs on this computer through Ollama or llama.cpp (a graphics card helps). Choose “or use a local model” to connect it.</p>
      <p>
        <span className="font-medium text-amber-50">OpenRouter:</span> one paid account and key that reaches many AI models; you pay per use, and these jobs cost little.{" "}
        <a href="https://openrouter.ai/keys" target="_blank" rel="noopener noreferrer" className="text-cyan-200 underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-cyan-300">Open openrouter.ai/keys</a>:
        sign up, add credit, create a key, and paste it here.
      </p>
      <div className="max-w-xl space-y-2">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <label htmlFor="setup-background-key" className="text-body font-medium text-white/75">
            OpenRouter API key <span className="text-white/40">(optional)</span>
          </label>
          <button type="button" onClick={onUseLocal} className="text-body text-cyan-200 underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-cyan-300">
            or use a local model
          </button>
        </div>
        <input id="setup-background-key" type="password" autoComplete="off" placeholder="sk-or-..." value={key}
          disabled={saving} onChange={(event) => setKey(event.target.value)}
          className="min-h-11 w-full rounded-xl border border-white/15 bg-slate-950/70 px-4 text-reading text-white/90 outline-none placeholder:text-white/30 focus-visible:border-cyan-300/60" />
      </div>
      {keySavedWithoutModel && !error && (
        <p role="status" className="text-amber-50">Key saved, but no small model could be set up from it yet. Try a local model, or add one later in Settings.</p>
      )}
      {error && <p role="alert" className="text-red-100/85">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={!trimmed || saving} onClick={() => void add()}
          className="min-h-11 rounded-lg border border-cyan-300/30 px-4 text-cyan-100 focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-50">
          {saving ? "Adding…" : "Add key"}
        </button>
        <button type="button" disabled={saving} onClick={onSkip}
          className="min-h-11 rounded-lg border border-white/20 px-4 text-cyan-100 focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-50">
          Skip for now
        </button>
      </div>
    </div>
  );
}
