"use client";

import { useRef, useState, type ChangeEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/lib/ui";
import { fetchAvatarHealth, portraitUrl } from "./liveAvatarApi";

/**
 * One bot's live-avatar portrait in its profile editor (TASK-2867). The
 * avatar service stores portraits, so the field only shows when a service
 * URL is configured on the Avatar page (Animations view).
 */
export function LivePortraitEditor({ slug }: { slug: string }) {
  const health = useQuery({ queryKey: ["avatar-live", "health"], queryFn: () => fetchAvatarHealth(), staleTime: 60_000 });
  if (!health.data?.configured) return null;
  return <PortraitField key={slug} slug={slug} unreachable={health.data.reachable === false} />;
}

function PortraitField({ slug, unreachable }: { slug: string; unreachable: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [version, setVersion] = useState(0);
  const [hasPortrait, setHasPortrait] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const src = `${portraitUrl(slug)}?v=${version}`;

  const upload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusy(true); setError(null);
    try {
      const res = await fetch(portraitUrl(slug), { method: "PUT", body: file });
      if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { detail?: string } | null)?.detail ?? `Upload failed (${res.status})`);
      setVersion((v) => v + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed");
    } finally { setBusy(false); }
  };

  const remove = async () => {
    setBusy(true); setError(null);
    try {
      const res = await fetch(portraitUrl(slug), { method: "DELETE" });
      if (!res.ok) throw new Error(`Remove failed (${res.status})`);
      setVersion((v) => v + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Remove failed");
    } finally { setBusy(false); }
  };

  return (
    <div className="space-y-2" data-live-portrait>
      <p className="text-body text-white/85">Live avatar portrait</p>
      <div className="flex flex-wrap items-center gap-3">
        <div className="h-16 w-16 shrink-0 overflow-hidden rounded-lg bg-black/30">
          <img
            key={src}
            src={src}
            alt={hasPortrait ? "Live avatar portrait" : ""}
            className={hasPortrait ? "h-full w-full object-cover" : "hidden"}
            onLoad={() => setHasPortrait(true)}
            onError={() => setHasPortrait(false)}
          />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-caption text-white/65">
            {hasPortrait === null ? "Checking…" : hasPortrait ? "Portrait set" : unreachable ? "Avatar service unreachable" : "No portrait"}
          </p>
          <p className="text-caption text-white/45">A front-facing photo, up to 15 MB. The live avatar needs it before it can start.</p>
        </div>
        <div className="flex gap-2">
          <input ref={input} type="file" accept="image/*" className="hidden" onChange={(e) => void upload(e)} />
          <Button className="min-h-11" variant="secondary" disabled={busy} onClick={() => input.current?.click()}>
            {hasPortrait ? "Replace" : "Upload"}
          </Button>
          {hasPortrait ? <Button className="min-h-11" variant="danger" disabled={busy} onClick={() => void remove()}>Remove</Button> : null}
        </div>
      </div>
      {error ? <p role="alert" className="text-caption text-rose-200">{error}</p> : null}
    </div>
  );
}
