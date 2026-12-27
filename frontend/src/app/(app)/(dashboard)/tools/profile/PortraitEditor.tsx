"use client";

import { useRef, useState, type ChangeEvent } from "react";
import { requestJson } from "@/lib/apiClient";
import { readImageFile } from "@/lib/readImageFile";
import { Button } from "@/lib/ui";

const MAX_BYTES = 15 * 1024 * 1024;

const portraitUrl = (slug: string) => `/api/llm/profiles/bot/${encodeURIComponent(slug)}/portrait`;

async function send(slug: string, init: RequestInit): Promise<void> {
  await requestJson(portraitUrl(slug), init, "Couldn't save it");
}

/** Why the picture didn't show: an image tag can't tell "none saved" from a failed request. */
async function missingOrFailed(src: string): Promise<"none" | "failed"> {
  const res = await fetch(src).catch(() => null);
  return res?.status === 404 ? "none" : "failed";
}

/** The photo a bot makes selfies from (TASK-4121). It saves at once, apart from the page's save bar. */
export function PortraitEditor({ slug, readOnly = false }: { slug: string; /** Just the photo, when there is one. */ readOnly?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [version, setVersion] = useState(0);
  const [seen, setSeen] = useState<{ src: string; state: "set" | "none" | "failed" } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const src = `${portraitUrl(slug)}?v=${version}`;
  const state = seen?.src === src ? seen.state : "checking";
  const hasPortrait = state === "set";
  const label = { checking: "Checking…", set: "Portrait set", none: "No portrait", failed: "Couldn't load the portrait" }[state];

  const run = async (change: () => Promise<void>) => {
    setBusy(true); setError(null);
    try {
      await change();
      setVersion((v) => v + 1);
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
      await send(slug, {
        method: "PUT",
        // The API proxy passes text bodies only, so the picture travels as a data URL.
        body: JSON.stringify({ data_url: await readImageFile(file) }),
      });
    });
  };

  return (
    <div className="space-y-2" data-bot-portrait hidden={readOnly && (state === "checking" || state === "none")}>
      <p className="text-body text-white/85">Portrait</p>
      <div className="flex flex-wrap items-center gap-3">
        <div className="h-16 w-16 shrink-0 overflow-hidden rounded-lg bg-black/30">
          <img
            key={src}
            src={src}
            alt={hasPortrait ? "Portrait" : ""}
            className={hasPortrait ? "h-full w-full object-cover" : "hidden"}
            onLoad={() => setSeen({ src, state: "set" })}
            onError={() => void missingOrFailed(src).then((why) => setSeen({ src, state: why }))}
          />
        </div>
        <div className="min-w-0 flex-1 basis-40">
          <p className="text-caption text-white/65">
            {busy ? "Saving…" : label}
          </p>
          <p className="text-caption text-white/45">
            The bot makes selfies from this photo.{!readOnly && " That needs an image provider, which gets the photo each time. Front-facing works best, up to 15 MB."}
          </p>
        </div>
        <div className="flex gap-2">
          {!readOnly && <input ref={input} type="file" accept="image/jpeg,image/png,image/gif,image/webp" aria-label="Portrait photo" className="hidden" onChange={upload} />}
          {state === "failed" ? (
            <Button className="min-h-11" variant="secondary" disabled={busy} onClick={() => setVersion((v) => v + 1)}>Try again</Button>
          ) : readOnly ? null : (
            <Button className="min-h-11" variant="secondary" disabled={busy || state === "checking"} onClick={() => input.current?.click()}>
              {hasPortrait ? "Replace" : "Upload"}
            </Button>
          )}
          {hasPortrait && !readOnly ? (
            <Button className="min-h-11" variant="danger" disabled={busy} onClick={() => void run(() => send(slug, { method: "DELETE" }))}>Remove</Button>
          ) : null}
        </div>
      </div>
      {error ? <p role="alert" className="text-caption text-rose-200">{error}</p> : null}
    </div>
  );
}
