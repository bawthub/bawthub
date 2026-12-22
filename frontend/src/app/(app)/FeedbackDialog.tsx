"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "@/lib/routing";
import { X, Loader2, ImagePlus, Camera, MapPin } from "lucide-react";
import { notify } from "@/app/notifications";
import { Textarea } from "@/lib/ui";
import { Button } from "@/lib/ui/Button";
import { PopupShell } from "@/lib/ui/PopupShell";
import { chatUploadImage } from "../../lib/uploads";
import { readImageFile } from "../../lib/readImageFile";
import { feedbackApi, onPage } from "@/lib/feedback";
import { useAppActionStore } from "../appActions/appActionStore";
import { captureAvatarFrame } from "../avatar/clipReview/clipShot";
import { useFeedbackStore } from "../feedback/feedbackStore";
import FeedbackList from "../feedback/FeedbackList";

/** "/tasks/TASK-3639" → "Tasks › TASK-3639". */
export function pageLabel(pathname: string): string {
  const parts = pathname.split(/[?#]/)[0].split("/").filter(Boolean);
  if (!parts.length) return "Home";
  return parts.map((p) => decodeURIComponent(p))
    .map((p) => (/^[a-z]/.test(p) ? p.charAt(0).toUpperCase() + p.slice(1) : p)).join(" › ");
}

/** The current frame: the avatar's canvas when there is one, else the tab (desktop browsers ask first). */
async function captureScreen(): Promise<string | null> {
  const avatar = captureAvatarFrame();
  if (avatar) return avatar;
  const md = navigator.mediaDevices as MediaDevices & { getDisplayMedia?: (o: object) => Promise<MediaStream> };
  if (!md?.getDisplayMedia) return null;
  const stream = await md.getDisplayMedia({ video: true, preferCurrentTab: true } as object);
  try {
    const video = document.createElement("video");
    video.srcObject = stream;
    video.muted = true;
    await video.play();
    const c = document.createElement("canvas");
    c.width = video.videoWidth;
    c.height = video.videoHeight;
    c.getContext("2d")?.drawImage(video, 0, 0);
    return c.toDataURL("image/jpeg", 0.85);
  } finally {
    stream.getTracks().forEach((t) => t.stop());
  }
}

/**
 * TASK-3646: the Feedback button saves one line to the feedback list, with the
 * page it was given on and an optional screenshot. No task card, bot or
 * project. Opened by the "feedback" app action (TASK-1447); `AppActionHost`
 * keeps the one instance mounted, so an unsent draft survives a close.
 */
export default function FeedbackDialog() {
  const pathname = usePathname() || "/";
  const run = useAppActionStore((s) => s.feedback);
  const closeFeedback = useAppActionStore((s) => s.closeFeedback);
  const open = run !== null;

  const [text, setText] = useState("");
  // A run with text (e.g. "/feedback the save button is gone") prefills once per run.
  const [appliedRun, setAppliedRun] = useState<number | null>(null);
  if (run && run.openId !== appliedRun) {
    setAppliedRun(run.openId);
    if (run.prefill) setText(run.prefill);
  }
  const [image, setImage] = useState<{ assetId: string; url: string } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showList, setShowList] = useState(false);
  const lock = useRef(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);

  const items = useFeedbackStore((s) => s.items);
  const load = useFeedbackStore((s) => s.load);
  const put = useFeedbackStore((s) => s.put);
  useEffect(() => { if (open) load(); }, [open, load]);
  const hereCount = (items ?? []).filter((i) => i.status !== "done" && onPage(i, pathname)).length;

  useEffect(() => {
    // Touch devices: no autofocus (iOS won't raise the keyboard from a timer and it pushes the sheet off screen).
    if (open && !window.matchMedia("(pointer: coarse)").matches) setTimeout(() => textRef.current?.focus(), 50);
  }, [open]);

  const attach = useCallback(async (dataUrl: string, name: string) => {
    setUploading(true);
    setError(null);
    try {
      const r = await chatUploadImage(dataUrl, name);
      setImage({ assetId: r.assetId, url: r.urls.thumb ?? r.urls.original });
    } catch (e) {
      setError(`Couldn't attach the image: ${e instanceof Error ? e.message : "upload failed"}`);
    } finally {
      setUploading(false);
    }
  }, []);

  const attachFile = useCallback((file: File | undefined) => {
    if (!file || !file.type.startsWith("image/")) return;
    void readImageFile(file).then((dataUrl) => attach(dataUrl, file.name), (e: Error) => setError(e.message));
  }, [attach]);

  const screenshot = useCallback(async () => {
    try {
      const shot = await captureScreen();
      if (shot) await attach(shot, "screenshot.jpg");
      else setError("This browser can't take a screenshot; attach or paste an image instead.");
    } catch { /* the user cancelled the share prompt */ }
  }, [attach]);

  const close = useCallback(() => { if (!lock.current) closeFeedback(); }, [closeFeedback]);

  const save = useCallback(async () => {
    if (lock.current || uploading || (!text.trim() && !image)) return;
    lock.current = true;
    setSaving(true);
    setError(null);
    try {
      put(await feedbackApi.create(text.trim(), pathname.split(/[?#]/)[0] || "/", image?.assetId ?? null));
      notify("Feedback saved", { tone: "success", source: "Feedback" });
      setText("");
      setImage(null);
      lock.current = false;
      closeFeedback();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save");
    } finally {
      lock.current = false;
      setSaving(false);
    }
  }, [text, image, uploading, pathname, put, closeFeedback]);

  if (!open) return null;
  return (
    <PopupShell label="Feedback" onClose={close} closeDisabled={saving} presentation="sheet" keyboardViewport
      onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void save(); } }}
      overlayClassName="bg-black/50 backdrop-blur-sm animate-fade-in"
      panelClassName="!border-[var(--border-default)] !bg-[var(--surface-solid)] animate-scale-in">
      <div className="flex items-center justify-between gap-2 px-4 pt-3">
        <p className="text-body font-semibold text-[var(--text-primary)]">Feedback</p>
        <div className="flex min-w-0 items-center gap-1">
          <span className="inline-flex min-w-0 items-center gap-1 truncate rounded-full border border-white/15 px-2.5 py-1 text-caption text-white/75" title={pathname}>
            <MapPin className="h-3.5 w-3.5 flex-none text-rose-300" /> <span className="truncate">{pageLabel(pathname)}</span>
          </span>
          <button type="button" aria-label="Close feedback" disabled={saving} onClick={close}
            className="inline-flex h-11 w-11 flex-none items-center justify-center rounded-lg text-[var(--text-tertiary)] hover:bg-[var(--surface-2)] hover:text-white">
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 pb-3">
        {error && <div className="rounded-lg border border-red-400/30 bg-red-500/10 px-3 py-2 text-caption text-red-300">{error}</div>}
        <Textarea ref={textRef} autoGrow minRows={3} maxRows={8} value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.metaKey && !e.ctrlKey) { e.preventDefault(); void save(); } }}
          onPaste={(e) => {
            const f = Array.from(e.clipboardData.items).find((i) => i.kind === "file" && i.type.startsWith("image/"))?.getAsFile();
            if (f) { e.preventDefault(); attachFile(f); }
          }}
          placeholder="What's wrong, or what should be different?" className="!rounded-lg" />
        {image && (
          <div className="relative w-fit">
            <img src={image.url} alt="Attached screenshot" className="h-16 rounded-md border border-[var(--border-emphasis)] object-cover" />
            <button type="button" aria-label="Remove image" onClick={() => setImage(null)}
              className="absolute -right-2 -top-2 flex h-6 w-6 items-center justify-center rounded-full bg-red-500/90 text-white">
              <X className="h-3 w-3" />
            </button>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-1.5">
          <Button type="button" onClick={() => void screenshot()} disabled={uploading} className="min-h-9"><Camera className="h-3.5 w-3.5" /> Screenshot</Button>
          <Button type="button" onClick={() => fileRef.current?.click()} disabled={uploading} className="min-h-9"><ImagePlus className="h-3.5 w-3.5" /> Attach image</Button>
          {uploading && <Loader2 className="h-4 w-4 animate-spin text-blue-300" />}
          <Button type="button" aria-expanded={showList} onClick={() => setShowList((v) => !v)} className="ml-auto min-h-9">
            {showList ? "Hide list" : `See list (${hereCount} here)`}
          </Button>
          <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/gif,image/webp" className="hidden"
            onChange={(e) => { attachFile(e.target.files?.[0]); e.target.value = ""; }} />
        </div>
        {showList && <div className="border-t border-white/10 pt-3"><FeedbackList page={pathname} /></div>}
      </div>

      <div className="flex items-center justify-end gap-2 border-t border-[var(--border-default)] px-4 py-3">
        <Button type="button" disabled={saving} onClick={close} className="min-h-11">Cancel</Button>
        <Button type="button" variant="primary" onClick={() => void save()} disabled={saving || uploading || (!text.trim() && !image)} className="min-h-11">
          {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Save
        </Button>
      </div>
    </PopupShell>
  );
}
