"use client";

import {
  useState,
  useRef,
  useCallback,
  useEffect,
  useLayoutEffect,
  type ChangeEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { Plus, ArrowUp, X, Sparkles, Wand2, Undo2, Loader2, SlidersHorizontal } from "lucide-react";
import { useImageAttachments } from "@/app/chat/useImageAttachments";
import { useTouchDevice } from "@/app/chat/viewport/useTouchDevice";
import { useDismissComposerActions } from "@/app/chat/useDismissComposerActions";
import { usePromptExpansion } from "./usePromptExpansion";
import { loadStudioReference, saveStudioReference } from "../_lib/studioReferenceImage";
import PromptSettings, {
  ASPECTS,
  DURATIONS,
  RESOLUTIONS,
  settingsSummary,
  type Mode,
  type PromptBarOption,
  type PromptModel,
  type PromptSettingsValues,
} from "./PromptSettings";

export type { PromptBarOption } from "./PromptSettings";
type Option = PromptBarOption;

/** Small square control, same footprint as the chat composer's buttons. */
const ICON_BTN =
  "flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg text-white/60 transition hover:bg-white/8 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/70 disabled:cursor-not-allowed disabled:opacity-30";

/** Pick the aspect option whose ratio is closest (log-scale) to a target W/H. */
function closestAspect(ratio: number, options: Option[]): string {
  let best = options[0]?.value ?? "1:1";
  let bestDiff = Infinity;
  for (const o of options) {
    const [w, h] = o.value.split(":").map(Number);
    if (!w || !h) continue;
    const diff = Math.abs(Math.log(w / h) - Math.log(ratio));
    if (diff < bestDiff) {
      bestDiff = diff;
      best = o.value;
    }
  }
  return best;
}

/** Same ceiling as the chat composer; longer (e.g. expanded) prompts scroll. */
const MAX_TEXTAREA_PX = 160;

interface PromptBarProps {
  mode?: Mode;
  /**
   * `originalPrompt` is set when the submitted prompt came from expansion.
   * Return (or resolve) `false` when the submission was rejected: the
   * composer then keeps the prompt and its expansion original for a retry.
   */
  onSubmit: (prompt: string, sourceImage?: string, originalPrompt?: string) => void | boolean | Promise<boolean | void>;
  /** Rewrites a short prompt with an optional attached reference image. */
  onExpand?: (prompt: string, sourceImage?: string) => Promise<string>;
  draft?: string;
  onDraftChange?: (text: string) => void;
  initialOriginal?: string | null;
  onOriginalChange?: (original: string | null) => void;
  attachmentScope?: string;
  /** Whether the provider accepts a reference image; hides attach when false. */
  imageInput?: boolean;
  durationOptions?: PromptBarOption[];
  /** Reports the bar's rendered height so the page can pad content above it. */
  onHeightChange?: (height: number) => void;
  /** Status/notices shown above the composer, inside the fixed area, so they never push the gallery. */
  dock?: ReactNode;
  /** Things-to-avoid text; the field is shown only when a change handler is given. */
  negativePrompt?: string;
  onNegativePromptChange?: (text: string) => void;
  disabled?: boolean;
  model: PromptModel | null;
  onPickModel: () => void;
  /** The model picker is open on top: the settings stay put beneath it. */
  pickingModel?: boolean;
  aspectRatio: string;
  aspectOptions?: PromptBarOption[];
  onAspectRatioChange: (ratio: string) => void;
  duration: number;
  onDurationChange: (duration: number) => void;
  resolution: string;
  resolutionOptions?: PromptBarOption[];
  onResolutionChange: (resolution: string) => void;
  /** Prefill the composer with a prompt; bump `id` to re-apply the same text. */
  seed?: { text: string; id: number } | null;
}

export default function PromptBar({
  mode = "image",
  onSubmit,
  disabled,
  model,
  onPickModel,
  pickingModel = false,
  aspectRatio,
  aspectOptions,
  onAspectRatioChange,
  duration,
  onDurationChange,
  resolution,
  resolutionOptions,
  onResolutionChange,
  seed,
  onExpand,
  draft,
  onDraftChange,
  initialOriginal,
  onOriginalChange,
  attachmentScope = "__studio-imagine__",
  imageInput = true,
  durationOptions,
  onHeightChange,
  dock,
  negativePrompt = "",
  onNegativePromptChange,
}: PromptBarProps) {
  const isImage = mode === "image";
  const [localPrompt, setLocalPrompt] = useState("");
  const prompt = draft ?? localPrompt;
  const setPrompt = onDraftChange ?? setLocalPrompt;
  // Latest draft, read when an async submission settles so it only clears
  // the draft it actually submitted, never a newer seed or edit.
  const latestPrompt = useRef(prompt);
  useLayoutEffect(() => { latestPrompt.current = prompt; }, [prompt]);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Shared attachment plumbing — paste, drop, file-picker, downscale, and
  // preview lifecycle are all owned by the same hook chat uses. Single-slot
  // for Studio so a new attach replaces the current reference image.
  const imageAttach = useImageAttachments(attachmentScope, { maxImages: 1 });
  const attached = imageAttach.images[0] ?? null;
  const initialAttachmentId = useRef(attached?.id);
  const restoringImage = useRef(false);
  const [attachmentStorageError, setAttachmentStorageError] = useState(false);
  const [sourceAspect, setSourceAspect] = useState<number | null>(null);
  const addFiles = imageAttach.addFiles;
  useEffect(() => {
    if (!imageInput || attached) return;
    let active = true;
    void loadStudioReference(attachmentScope).then((file) => {
      if (active && file) {
        restoringImage.current = true;
        return addFiles([file]);
      }
    }).catch(() => { if (active) setAttachmentStorageError(true); });
    return () => { active = false; };
  }, [attachmentScope, addFiles, imageInput, attached]);
  useEffect(() => {
    if (!attached || !imageInput) return;
    void saveStudioReference(attachmentScope, attached.file)
      .catch(() => setAttachmentStorageError(true));
  }, [attached, attachmentScope, imageInput]);
  const expansion = usePromptExpansion(
    prompt, setPrompt, onExpand, imageInput ? attached?.dataUrl : undefined,
    initialOriginal, onOriginalChange,
  );
  const rootRef = useRef<HTMLDivElement>(null);
  const settingsRef = useRef<HTMLDivElement>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  useDismissComposerActions(settingsOpen && !pickingModel, settingsRef, setSettingsOpen);
  // Chat's rule: on touch, typing hands the row to the text; send stays.
  const isTouch = useTouchDevice();
  const collapseForTyping = isTouch && prompt.trim().length > 0;

  const settings: PromptSettingsValues = {
    mode,
    model,
    onPickModel,
    resolution,
    resolutionOptions: resolutionOptions ?? RESOLUTIONS[mode],
    onResolutionChange,
    duration,
    durationOptions: durationOptions ?? DURATIONS,
    onDurationChange,
    aspectRatio,
    aspectOptions: aspectOptions ?? ASPECTS[mode],
    onAspectRatioChange,
    negativePrompt,
    onNegativePromptChange,
    disabled,
  };
  const summary = settingsSummary(settings);

  const canSubmit = prompt.trim().length > 0 && !disabled && !expansion.expanding;

  const autoResize = useCallback(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.min(ta.scrollHeight, MAX_TEXTAREA_PX)}px`;
  }, []);

  // The bar is fixed and grows with its text, so the page can't use a static
  // bottom padding without content sliding under it.
  useEffect(() => {
    const el = rootRef.current;
    if (!el || !onHeightChange) return;
    const report = () => onHeightChange(el.getBoundingClientRect().height);
    report();
    const observer = new ResizeObserver(report);
    observer.observe(el);
    return () => observer.disconnect();
  }, [onHeightChange]);

  useEffect(() => {
    autoResize();
  }, [prompt, autoResize]);

  // Prefill from a reused prompt (e.g. "Copy prompt to composer"), then focus
  // the textarea with the caret at the end so it's ready to edit or send.
  useEffect(() => {
    if (!seed) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      expansion.reset();
      setPrompt(seed.text);
      const ta = textareaRef.current;
      if (ta) {
        ta.focus();
        requestAnimationFrame(() => {
          ta.selectionStart = ta.selectionEnd = ta.value.length;
        });
      }
    });
    return () => {
      cancelled = true;
    };
    // expansion.reset is stable; re-run only for a new seed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed]);

  const clearSourceImage = useCallback(() => {
    if (attached) imageAttach.removeImage(attached.id);
    void saveStudioReference(attachmentScope, null)
      .catch(() => setAttachmentStorageError(true));
    setSourceAspect(null);
  }, [attached, attachmentScope, imageAttach]);

  const submit = useCallback(() => {
    if (!canSubmit) return;
    const result = onSubmit(
      prompt.trim(),
      imageInput ? attached?.dataUrl : undefined,
      expansion.original ?? undefined,
    );
    // Clear only once the submission is accepted; a rejection keeps the text.
    const submitted = prompt;
    const clear = (ok: boolean | void) => {
      if (ok === false || latestPrompt.current !== submitted) return;
      setPrompt("");
      expansion.reset();
    };
    if (result instanceof Promise) void result.then(clear, () => undefined);
    else clear(result);
    // Keep the reference image attached so another variation can be generated.
  }, [attached, canSubmit, expansion, imageInput, onSubmit, prompt, setPrompt]);

  const { clearError, reset: resetExpansion } = expansion;
  const handleChange = useCallback((e: ChangeEvent<HTMLTextAreaElement>) => {
    setPrompt(e.target.value);
    clearError();
    if (!e.target.value.trim()) resetExpansion();
  }, [clearError, resetExpansion, setPrompt]);

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        submit();
      }
    },
    [submit],
  );

  // Whenever the attached reference image changes, decode it to learn its
  // real dimensions and snap the aspect-ratio control to the closest option.
  // Keyed on attachment id so re-renders don't retrigger the decode.
  useEffect(() => {
    // sourceAspect is only read while an image is attached; clearSourceImage resets it.
    if (!attached) return;
    let cancelled = false;
    const shouldSnap = !restoringImage.current && attached.id !== initialAttachmentId.current;
    restoringImage.current = false;
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        const ar = img.naturalWidth / img.naturalHeight;
        setSourceAspect(ar);
        // Snap within what this provider offers, never the generic list. While
        // that isn't known, the saved shape stands.
        if (shouldSnap && settings.aspectOptions.length > 0) onAspectRatioChange(closestAspect(ar, settings.aspectOptions));
      }
    };
    img.src = attached.previewUrl;
    return () => {
      cancelled = true;
    };
    // mode and onAspectRatioChange are intentionally omitted — we only want
    // to re-snap when a NEW image is attached, not when the caller switches
    // modes with the same image already attached.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attached?.id]);

  return (
    // Left edge follows the pinned-chat split, so the bar stays in the route pane.
    <div
      ref={rootRef}
      className="pointer-events-none fixed right-0 bottom-0 z-40 px-3 pb-3 sm:px-4 sm:pb-4"
      style={{ left: "var(--workspace-route-pane-left, 0px)" }}
    >
      <div ref={settingsRef} className="pointer-events-auto relative mx-auto w-full max-w-2xl">
        {/* Settings popup: a sibling of the glass panel, not a child, so its own
            glass never nests inside the panel's backdrop filter. */}
        {settingsOpen && (
          <div
            data-composer-actions-panel
            role="dialog"
            aria-label="Generation settings"
            className="chat-settings-popover absolute bottom-full right-0 z-50 mb-2 max-h-[min(70dvh,32rem)] w-[20rem] max-w-full overflow-x-hidden overflow-y-auto overscroll-contain rounded-xl border border-cyan-200/15 py-1 shadow-xl"
          >
            <PromptSettings {...settings} />
          </div>
        )}

        <div className="glass-panel rounded-xl border border-white/10 p-1.5 shadow-[0_20px_60px_-30px_rgba(0,0,0,0.9)] transition focus-within:border-white/20">
          {/* Dock: composer status shares the one glass surface. */}
          {dock && (
            <div className="scrollbar-thin scrollbar-thumb-white/20 scrollbar-track-transparent mb-1.5 max-h-[35vh] space-y-2 overflow-y-auto border-b border-white/10 p-1 pb-2">
              {dock}
            </div>
          )}

          {attachmentStorageError && (
            <div role="status" className="px-1.5 text-caption text-amber-200">
              Couldn&apos;t save the reference image locally; reattach it after a reload.
            </div>
          )}
          {(expansion.error || expansion.original !== null || expansion.expanding) && (
            <div className="flex min-h-8 items-center gap-2 px-1.5 text-caption" aria-live="polite">
              {expansion.expanding && <span className="text-white/60">Writing a detailed prompt…</span>}
              {expansion.error && <span className="text-rose-300/90">Couldn&apos;t expand: {expansion.error}</span>}
              {expansion.original !== null && !expansion.expanding && (
                <>
                  <span className="text-white/60">Expanded. Edit it or send as is.</span>
                  <button
                    type="button"
                    onClick={expansion.undo}
                    className="ml-auto flex min-h-8 items-center gap-1 rounded-lg px-2 text-white/70 transition hover:bg-white/8 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/70"
                  >
                    <Undo2 className="h-3.5 w-3.5" />
                    Undo
                  </button>
                </>
              )}
            </div>
          )}

          {/* One row, like chat: small controls flank a text field that takes
              every spare pixel. */}
          <div className="flex items-end gap-x-1">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/jpeg,image/png,image/gif,image/webp"
              className="hidden"
              onChange={imageAttach.handleFileSelect}
            />
            {imageInput && !collapseForTyping && (
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className={ICON_BTN}
                title="Attach reference image"
                aria-label="Attach reference image"
              >
                <Plus className="h-4.5 w-4.5" />
              </button>
            )}
            {imageInput && attached && (
              <div
                className="relative h-9 flex-shrink-0 overflow-hidden rounded-lg border border-cyan-300/40"
                style={{ aspectRatio: sourceAspect ?? 1, maxWidth: "3.5rem" }}
              >
                <img src={attached.previewUrl} alt="Reference" className="h-full w-full object-cover" />
                <button
                  type="button"
                  onClick={clearSourceImage}
                  className="absolute right-0 top-0 rounded-bl-md bg-black/80 p-0.5 text-white/80"
                  title="Remove reference image"
                  aria-label="Remove reference image"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            )}

            <div className="relative min-w-0 flex-1">
              <textarea
                ref={textareaRef}
                value={prompt}
                onChange={handleChange}
                onKeyDown={handleKeyDown}
                onPaste={imageAttach.handlePaste}
                placeholder={isImage ? "Describe an image" : "Describe a video"}
                rows={1}
                disabled={disabled || expansion.expanding}
                aria-label="Image prompt"
                className="scrollbar-none block w-full min-w-0 resize-none overflow-y-auto border-none bg-transparent px-1.5 py-1.5 text-reading text-white outline-none placeholder:text-white/40 disabled:opacity-50 sm:text-reading"
                style={{ maxHeight: `${MAX_TEXTAREA_PX}px`, resize: "none" }}
              />
            </div>

            {!collapseForTyping && (
              <button
                type="button"
                onClick={() => setSettingsOpen((open) => !open)}
                aria-expanded={settingsOpen}
                aria-haspopup="dialog"
                title={summary || "Settings"}
                aria-label={summary ? `Settings: ${summary}` : "Settings"}
                className={`${ICON_BTN} relative sm:w-auto sm:gap-1.5 sm:px-2 ${settingsOpen ? "bg-white/12 text-white" : ""}`}
              >
                <SlidersHorizontal className="h-4 w-4" />
                <span className="hidden max-w-[18rem] truncate text-caption font-medium sm:inline">{summary || "Settings"}</span>
                {negativePrompt.trim() && onNegativePromptChange && (
                  <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-cyan-300 sm:hidden" aria-hidden />
                )}
              </button>
            )}
            {onExpand && (
              <button
                type="button"
                onClick={() => void expansion.expand()}
                disabled={!prompt.trim() || disabled || expansion.expanding}
                className={ICON_BTN}
                title="Expand into a detailed prompt"
                aria-label="Expand into a detailed prompt"
              >
                {expansion.expanding ? <Loader2 className="h-4.5 w-4.5 animate-spin" /> : <Wand2 className="h-4.5 w-4.5" />}
              </button>
            )}
            <button
              type="button"
              onClick={submit}
              disabled={!canSubmit}
              className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-blue-500 to-purple-500 text-white transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/70 disabled:cursor-not-allowed disabled:opacity-30"
              title={isImage ? "Generate image" : "Generate video"}
              aria-label={isImage ? "Generate image" : "Generate video"}
            >
              {disabled ? <Sparkles className="h-4.5 w-4.5 animate-pulse" /> : <ArrowUp className="h-4.5 w-4.5" />}
            </button>
          </div>
        </div>
      </div>
      <div className="h-[env(safe-area-inset-bottom)]" />
    </div>
  );
}
