"use client";

/**
 * The ONLY constructor for HTML card documents (TASK-1546; TASK-678 Scratch
 * reuses this seam). Owns sandbox attributes, CSP wrapper, per-mount channel,
 * validated messages and sizing. Changing `mode` remounts a fresh frame.
 */
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { randomUuid } from "@/lib/randomUuid";
import {
  CARD_IFRAME_ALLOW,
  buildCardDocument,
  cardSandbox,
  normalizeCardBody,
  parseCardMessage,
  type CardAppStyles,
  type EmojiFont,
  type HtmlCardMode,
} from "./document";
import { browserNormalizeDeps } from "./browserDeps";

let instanceSeq = 0;
function newInstanceId(): string {
  instanceSeq += 1;
  return `card-${instanceSeq}-${randomUuid()}`;
}

export interface HtmlSandboxFrameProps {
  source: string;
  mode: HtmlCardMode;
  title: string;
  className?: string;
  style?: React.CSSProperties;
  /** Trusted parent CSS for `styles="app"` cards (TASK-1981). */
  appStyles?: CardAppStyles | null;
  /** The site's emoji font, when the card shows emoji (TASK-4764). */
  emojiFont?: EmojiFont | null;
  onReady?: () => void;
  onResize?: (height: number) => void;
  onRuntimeError?: (code: "runtime-error" | "unhandled-rejection") => void;
}

const RESIZE_MIN_INTERVAL_MS = 100; // <= 10 accepted resizes per second

export function HtmlSandboxFrame({ source, mode, title, className, style, appStyles = null, emojiFont = null, onReady, onResize, onRuntimeError }: HtmlSandboxFrameProps) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  // A fresh instance per (source, mode) mount; stale frames' messages never match.
  const instance = useMemo(() => newInstanceId(), [source, mode]); // eslint-disable-line react-hooks/exhaustive-deps
  const srcDoc = useMemo(() => {
    // No DOM parser (SSR/tests): render no frame rather than an unsanitized one.
    if (typeof DOMParser === "undefined" || typeof window === "undefined") return null;
    const body = normalizeCardBody(source, mode, browserNormalizeDeps);
    return buildCardDocument({ body, mode, instance, parentOrigin: window.location.origin, appStyles, emojiFont });
  }, [source, mode, instance, appStyles, emojiFont]);

  const callbacks = useRef({ onReady, onResize, onRuntimeError });
  useLayoutEffect(() => {
    callbacks.current = { onReady, onResize, onRuntimeError };
  });

  useEffect(() => {
    if (mode !== "run") return;
    let lastResize = 0;
    let pending: number | null = null;
    let raf = 0;
    let timer: number | undefined;
    const flush = () => {
      raf = 0;
      timer = undefined;
      if (pending !== null) callbacks.current.onResize?.(pending);
      pending = null;
      lastResize = performance.now();
    };
    const schedule = () => {
      if (raf || timer !== undefined) return;
      const wait = RESIZE_MIN_INTERVAL_MS - (performance.now() - lastResize);
      if (wait <= 0) raf = requestAnimationFrame(flush);
      else timer = window.setTimeout(() => { timer = undefined; raf = requestAnimationFrame(flush); }, wait);
    };
    const onMessage = (event: MessageEvent) => {
      const frameWindow = frameRef.current?.contentWindow;
      if (!frameWindow || event.source !== frameWindow) return;
      const msg = parseCardMessage(event.data, instance);
      if (!msg) return;
      if (msg.type === "ready") callbacks.current.onReady?.();
      else if (msg.type === "error") callbacks.current.onRuntimeError?.(msg.code);
      else if (msg.type === "resize") {
        pending = msg.height;
        schedule();
      }
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      if (raf) cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
  }, [instance, mode]);

  if (srcDoc === null) return <div className={className} style={{ ...style }} data-html-card-frame="pending" />;

  return (
    <iframe
      key={instance}
      ref={frameRef}
      title={title}
      srcDoc={srcDoc}
      sandbox={cardSandbox(mode)}
      allow={CARD_IFRAME_ALLOW}
      referrerPolicy="no-referrer"
      loading="lazy"
      data-html-card-mode={mode}
      className={className}
      style={{ border: 0, display: "block", width: "100%", colorScheme: "dark", ...style }}
    />
  );
}
