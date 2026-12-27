"use client";

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { copyToClipboard } from "./clipboard";
import { notify } from "./notifications/notify";
import { Button } from "./ui/Button";

/** Offers text back in a notice that stays until dismissed, for when its editor is gone. */
export function offerUnsavedText(text: string, message = "Your edit wasn't saved."): void {
  notify.warning(message, {
    durationMs: null, action: { label: "Copy my text", onClick: () => void copyToClipboard(text) },
  });
}

/** Takes text from an editor that is going away; false when nobody is keeping it. */
type KeepText = (text: string) => boolean;
export const KeepTextContext = createContext<KeepText | null>(null);

/** A text box whose form disappears when its record is deleted: hand over what was typed. */
export function useKeepTextWhenDeleted(text: string): void {
  const keep = useContext(KeepTextContext);
  const latest = useRef({ text, keep });
  useEffect(() => { latest.current = { text, keep }; });
  useEffect(() => () => {
    const { text: typed, keep: hand } = latest.current;
    if (typed.trim()) hand?.(typed);
  }, []);
}

interface KeptText { text: string; copied: boolean }

/**
 * Keeps what was being typed when a record is deleted, so its view can show the
 * text after the editors are gone. Text not copied by the time the view closes is
 * offered once more in a notice.
 */
export function useKeptText(deleted: boolean) {
  const [kept, setKept] = useState<KeptText[]>([]);
  // A layout effect, so it is set before the removed editors' own cleanups run.
  const keeping = useRef(false);
  useLayoutEffect(() => { keeping.current = deleted; }, [deleted]);
  const keep = useCallback<KeepText>((text) => {
    if (!keeping.current) return false;
    setKept((prev) => [...prev, { text, copied: false }]);
    return true;
  }, []);
  // The editor may have been far below the notice: bring the text into view, once.
  const noticeRef = useRef<HTMLDivElement>(null);
  const showNotice = useCallback(() => noticeRef.current?.scrollIntoView({ block: "nearest" }), []);
  const recovered = kept.length > 0;
  useLayoutEffect(() => { if (recovered) showNotice(); }, [recovered, showNotice]);
  const latest = useRef(kept);
  useEffect(() => { latest.current = kept; }, [kept]);
  useEffect(() => () => {
    for (const { text, copied } of latest.current) if (!copied) offerUnsavedText(text);
  }, []);
  const copy = useCallback(async (index: number, text: string) => {
    if (await copyToClipboard(text)) setKept((prev) => prev.map((k, i) => (i === index ? { ...k, copied: true } : k)));
  }, []);
  return { keep, kept, copy, noticeRef, showNotice };
}

export function KeptTextList({ kept, onCopy }: { kept: KeptText[]; onCopy: (index: number, text: string) => void }) {
  return kept.map(({ text, copied }, index) => (
    <div key={index} className="space-y-1.5">
      <p>You were typing this. It wasn’t saved:</p>
      <p tabIndex={0} aria-label="Your unsaved text" className="max-h-48 select-text overflow-y-auto whitespace-pre-wrap rounded-lg border border-white/10 bg-slate-950/50 px-2.5 py-2 text-white/90 focus-visible:outline-2 focus-visible:outline-sky-300">{text}</p>
      <Button type="button" variant="warning" className="min-h-11" onClick={() => onCopy(index, text)}>{copied ? "Copied" : "Copy my text"}</Button>
    </div>
  ));
}
