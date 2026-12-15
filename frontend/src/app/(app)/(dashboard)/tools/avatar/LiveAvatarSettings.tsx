"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, useSaveSection } from "@/lib/ui";
import { toolsApi } from "@/app/tools/api";
import {
  AVATAR_HEALTH_LABEL, avatarHealthState, fetchAvatarHealth, type AvatarHealthState,
} from "@/app/avatar/live/liveAvatarApi";

/** Global runtime setting read by the /api/avatar-live proxy (env AVATAR_SERVICE_URL is the fallback). */
const URL_KEY = "avatar.service_url";
const SETTINGS_KEY = ["llm-settings", "global", ""] as const;

/** Live photoreal avatar (TASK-2825): service URL and connection test. Portraits live in each bot's profile (TASK-2867). */
export function LiveAvatarSettings() {
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: SETTINGS_KEY, queryFn: () => toolsApi.getRuntimeSettings("global"), retry: false });
  const saved = settings.data?.settings.find((s) => s.key === URL_KEY)?.value;
  const savedUrl = typeof saved === "string" ? saved : "";
  const [draft, setUrl] = useState("");
  const [dirty, setDirty] = useState(false);
  const url = dirty ? draft : savedUrl;
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [health, setHealth] = useState<AvatarHealthState | null>(null);
  const [testing, setTesting] = useState(false);

  const save = async (): Promise<boolean> => {
    setMessage(null);
    try {
      await toolsApi.setRuntimeSetting("global", URL_KEY, url.trim());
      setDirty(false);
      setHealth(null);
      void queryClient.invalidateQueries({ queryKey: SETTINGS_KEY });
      setMessage({ tone: "ok", text: url.trim() ? "Saved. It applies within a few seconds." : "Saved. The live avatar is off." });
      return true;
    } catch (err) {
      setMessage({ tone: "error", text: err instanceof Error ? err.message : "Couldn't save the URL." });
      return false;
    }
  };
  // The URL saves from the page's save bar (TASK-3230).
  useSaveSection({ dirty: dirty && url.trim() !== savedUrl, save, discard: () => setDirty(false) });

  const test = async () => {
    setTesting(true);
    setHealth(avatarHealthState(await fetchAvatarHealth()));
    setTesting(false);
  };

  return (
    <section aria-labelledby="live-avatar-heading" className="space-y-3 rounded-2xl border border-[var(--border-default)] bg-[var(--surface-3)] p-4">
      <h2 id="live-avatar-heading" className="text-reading font-semibold text-[var(--text-primary)]">Live avatar</h2>
      <p className="text-reading text-[var(--text-secondary)]">
        Optional photoreal talking avatar service. Turn it on per bot from the chat voice menu, and set each bot&apos;s portrait in its profile under Bots. Leave the URL empty to turn it off.
      </p>
      <p className="text-caption text-[var(--text-secondary)]">
        Uses AVTR-1. Its model, renderer and streamer are licensed for personal, non-commercial use only (
        <a href="https://github.com/avaturn-live/avtr-1/blob/main/LICENSE.md" target="_blank" rel="noreferrer" className="underline">license</a>
        ). You build and download them yourself; they aren&apos;t part of BawtHub&apos;s images.
      </p>
      <div className="flex flex-col gap-2 @md:flex-row @md:items-center">
        <label htmlFor="live-avatar-url" className="sr-only">Avatar service URL</label>
        <input
          id="live-avatar-url"
          type="url"
          inputMode="url"
          placeholder="http://avatar-host:8095"
          value={url}
          onChange={(e) => { setUrl(e.target.value); setDirty(true); }}
          className="min-h-11 w-full rounded-lg border border-[var(--border-default)] bg-black/20 px-3 text-reading text-[var(--text-primary)] @md:max-w-md"
        />
        <div className="flex gap-2">
          <Button className="min-h-11" variant="secondary" disabled={testing || dirty} onClick={() => void test()}>
            {testing ? "Testing…" : "Test"}
          </Button>
        </div>
      </div>
      {settings.isError ? <p role="alert" className="text-reading text-rose-200">Couldn&apos;t load the saved URL. The server&apos;s environment setting still applies.</p> : null}
      {message ? <p role={message.tone === "error" ? "alert" : "status"} className={`text-reading ${message.tone === "error" ? "text-rose-200" : "text-emerald-200"}`}>{message.text}</p> : null}
      {health ? (
        <p role="status" className={`text-reading ${health === "ready" || health === "renderer_loaded" ? "text-emerald-200" : "text-amber-200"}`}>
          {AVATAR_HEALTH_LABEL[health]}
        </p>
      ) : null}
    </section>
  );
}
