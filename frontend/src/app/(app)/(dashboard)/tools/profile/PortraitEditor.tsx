"use client";

import { useRef, useState, type ChangeEvent } from "react";
import { requestJson } from "@/lib/apiClient";
import { portraitUrl } from "@/lib/bots/BotPortrait";
import { readImageFile } from "@/lib/readImageFile";
import { Button } from "@/lib/ui";

const MAX_BYTES = 15 * 1024 * 1024;

/**
 * Sets or removes the bot's portrait, which the page shows beside its name and
 * the bot makes selfies from (TASK-4121, TASK-4759). It saves at once, apart
 * from the page's save bar.
 */
export function PortraitEditor({ slug, hasPortrait, onChanged }: { slug: string; hasPortrait: boolean; /** Its new version, null once removed. */ onChanged: (portrait: string | null) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (change: () => Promise<RequestInit>) => {
    setBusy(true); setError(null);
    try {
      const saved = await requestJson<{ portrait: string | null }>(portraitUrl(slug), await change(), "Couldn't save it");
      onChanged(saved.portrait);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Try again.");
    } finally { setBusy(false); }
  };

  const upload = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    void run(async () => {
      if (file.size > MAX_BYTES) throw new Error("Pick a picture under 15 MB.");
      // The API proxy passes text bodies only, so the picture travels as a data URL.
      return { method: "PUT", body: JSON.stringify({ data_url: await readImageFile(file) }) };
    });
  };

  return (
    <div className="space-y-2" data-portrait-editor>
      <p className="text-body text-white/85">Portrait</p>
      <div className="flex flex-wrap items-center gap-2.5">
        <p className="min-w-0 flex-1 basis-full text-caption text-white/65 @md:basis-40">
          {busy ? "Saving… " : hasPortrait ? "Portrait set. " : "No portrait. "}
          Shown on the profile and before calls. Your image provider gets this picture each time the bot makes a selfie. Front-facing works best, up to 15 MB.
        </p>
        <div className="flex gap-2">
          <input ref={input} type="file" accept="image/jpeg,image/png,image/gif,image/webp" aria-label="Portrait photo" className="hidden" onChange={upload} />
          <Button className="min-h-11" variant="secondary" disabled={busy} onClick={() => input.current?.click()}>
            {hasPortrait ? "Replace" : "Upload"}
          </Button>
          {hasPortrait ? (
            <Button className="min-h-11" variant="danger" disabled={busy} onClick={() => void run(async () => ({ method: "DELETE" }))}>Remove</Button>
          ) : null}
        </div>
      </div>
      {error ? <p role="alert" className="text-caption text-rose-200">{error}</p> : null}
    </div>
  );
}
