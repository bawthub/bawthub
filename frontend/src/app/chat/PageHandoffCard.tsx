"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { ExternalLink, Keyboard, Maximize2, X } from "lucide-react";
import { SECONDARY } from "@/app/start/styles";
import { isLikelyMobile } from "@/app/likelyMobile";
import { useBackClosesViewer } from "@/lib/navigationGuard";
import {
  endPage, PAGE_PART, followedPage, pageSender, type PageCheck, type PageEnd, type PageHandoff, type PageInput,
} from "@/lib/pageHandoff";
import { ViewportOverlay } from "@/lib/ui/ViewportOverlay";
import type { MessageAttachment } from "./messageTypes";
import { pointerInput, typedInput } from "./pageInput";

const ENDED: Record<PageEnd, string> = {
  cleared: "Check cleared. I can continue.",
  done: "You’re done with this page. I’ll carry on from here.",
  cancelled: "You cancelled this. I won’t use the page.",
  expired: "Time ran out, so the page was closed.",
  lost: "The page closed before the check was cleared.",
};
const TROUBLE = "text-amber-100/85";

/**
 * TASK-4620: the page a bot is stuck on, live in the bot's own card, in place of
 * the still picture. Just the check is shown, to tap right there; where that
 * isn't known, a small picture opens the whole page. The user's taps and typing
 * go to the page as they happen, and the bot carries on by itself once the check
 * is gone.
 */
export default function PageHandoffCard({ page, still }: { page: PageHandoff; still?: MessageAttachment }) {
  const followed = followedPage(page.id);
  const { state, view, live: open, lost } = useSyncExternalStore(followed.subscribe, followed.now);
  const [problem, setProblem] = useState<string | null>(null);
  const [ending, setEnding] = useState(false);
  const [full, setFull] = useState(false);
  const [mobile] = useState(isLikelyMobile);
  const send = useMemo(() => pageSender(page.id, (failed) => setProblem(failed ? "That didn’t reach the page. Try again." : null)), [page.id]);

  if (state !== "waiting") {
    return <p data-message-part={PAGE_PART} role="status" className="px-2.5 py-2 text-body text-white/70">{ENDED[state]}</p>;
  }

  const end = async (how: "done" | "cancelled") => {
    setEnding(true);
    try {
      await endPage(page.id, how);
    } catch {
      setProblem("Couldn’t reach BawtHub. Try again.");
      setEnding(false);
    }
  };
  const stuck = view?.stuck === true;
  // Until the first live picture, the one the card came with, which takes no taps.
  const src = view ? view.picture : still?.urls.preview ?? still?.urls.original ?? null;
  const live = open && !!view?.picture;
  const check = view ? view.check : page.check;
  const site = <span className="font-medium text-white/90">{page.site}</span>;
  const said = (
    <div role="status" className="space-y-1 text-body leading-6 text-white/70 [overflow-wrap:anywhere]">
      {stuck ? <p>{site} didn’t accept the check here.</p> : <p>{site} needs a human check to {page.why}.</p>}
      {stuck && !page.url && <p>You can answer it at the computer it is open on.</p>}
      {view?.note && <p>{view.note}</p>}
      {(lost || problem) && <p role="alert" className={TROUBLE}>{problem ?? "Can’t show the page right now."}</p>}
    </div>
  );
  const elsewhere = stuck && page.url && (
    <a href={page.url} target="_blank" rel="noopener noreferrer" className={SECONDARY}>
      {mobile ? "Open it in your browser" : "Open it on this computer"}<ExternalLink className="h-4 w-4 shrink-0" aria-hidden="true" />
    </a>
  );
  const again = lost && <button type="button" className={SECONDARY} onClick={followed.retry}>Show it again</button>;
  const cancel = <button type="button" className={SECONDARY} disabled={ending} onClick={() => void end("cancelled")}>Cancel</button>;
  const small = !check && !stuck;
  return (
    <div data-message-part={PAGE_PART} onClick={(event) => event.stopPropagation()} className="@container/page px-2.5 pb-2.5 pt-2">
      <div className={small ? "flex items-center gap-3.5"
        : `grid max-w-[52rem] grid-cols-[minmax(0,1fr)] gap-2.5 ${stuck ? "" : "@min-[610px]/page:grid-cols-[minmax(0,1fr)_minmax(280px,25rem)] @min-[610px]/page:gap-x-5"}`}>
        {small && (
          <button type="button" onClick={() => setFull(true)} aria-label="Full screen"
            className="relative h-[200px] w-[120px] shrink-0 overflow-hidden rounded-lg bg-white/5 ring-1 ring-white/15 focus-visible:outline-2 focus-visible:outline-cyan-300">
            {src && <img src={src} alt="" draggable={false} className="h-full w-full object-cover object-top" />}
            <span aria-hidden="true" className="absolute inset-x-1.5 bottom-2 rounded-md bg-slate-800 py-1.5 text-center text-label font-semibold text-white">Full screen</span>
          </button>
        )}
        <div className={small ? "min-w-0 space-y-3.5" : "contents"}>
          <div className={small || stuck ? undefined : "@min-[610px]/page:self-end"}>{said}</div>
          {!small && !stuck && (
            <div className="min-w-0 max-w-[25rem] @min-[610px]/page:col-start-2 @min-[610px]/page:row-span-2 @min-[610px]/page:row-start-1 @min-[610px]/page:self-center">
              {/* One picture takes the taps. The strip keeps its room under full screen. */}
              {full ? <div style={{ aspectRatio: check!.shape }} /> : <PagePicture src={src} live={live} crop={check} mobile={mobile} send={send} />}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2 self-start">
            {elsewhere}
            {again}
            {!small && <button type="button" className={SECONDARY} onClick={() => setFull(true)}><Maximize2 className="h-4 w-4" aria-hidden="true" />Full screen</button>}
            {cancel}
          </div>
        </div>
      </div>
      {full && (
        <FullPage site={page.site} said={said} onClose={() => setFull(false)}>
          <PagePicture src={src} live={live} crop={null} mobile={mobile} send={send}>
            {elsewhere}
            {again}
            <button type="button" className={SECONDARY} disabled={ending} onClick={() => void end("done")}>Done</button>
            {cancel}
          </PagePicture>
        </FullPage>
      )}
    </div>
  );
}

function FullPage({ site, said, onClose, children }: { site: string; said: ReactNode; onClose: () => void; children: ReactNode }) {
  useBackClosesViewer();
  // The controls are on top: a phone's keyboard covers the bottom.
  return (
    <ViewportOverlay onClose={onClose} role="dialog" aria-modal="true" aria-label={site}
      className="fixed inset-0 z-popup flex flex-col gap-2.5 bg-slate-950 px-3 pb-[max(env(safe-area-inset-bottom,0px),0.75rem)] pt-[max(env(safe-area-inset-top,0px),0.75rem)]">
      <div className="mx-auto flex w-full max-w-[40rem] items-start gap-2">
        <div className="min-w-0 flex-1">{said}</div>
        <button type="button" onClick={onClose} aria-label="Leave full screen"
          className="-mr-2 -mt-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white/70 hover:text-white focus-visible:outline-2 focus-visible:outline-cyan-300">
          <X className="h-5 w-5" aria-hidden="true" />
        </button>
      </div>
      {children}
    </ViewportOverlay>
  );
}

/** The picture, taking taps and typing: only its part `crop` in the chat, all of it in full screen, under the controls. */
function PagePicture({ src, live, crop, mobile, send, children }: {
  src: string | null; live: boolean; crop: PageCheck | null; mobile: boolean; send: (event: PageInput) => void; children?: ReactNode;
}) {
  const field = useRef<HTMLInputElement>(null);
  const full = !crop;
  const hand = useMemo(() => pointerInput(send, full), [send, full]);
  const typed = useMemo(() => typedInput(send), [send]);
  useEffect(() => hand.leave, [hand]);
  // A percentage of its own box moves it, so the page's size needn't be known.
  const place: CSSProperties = crop ? { width: `${100 / crop.width}%`, transform: `translate(${-crop.x * 100}%, ${-crop.y * 100}%)` } : {};
  return (
    <div className={full ? "relative flex min-h-0 flex-1 flex-col gap-2.5" : "relative"}>
      {full && (
        <div className="mx-auto flex w-full max-w-[40rem] flex-wrap gap-2">
          {children}
          {mobile && (
            <button type="button" className={SECONDARY} disabled={!live} onClick={() => field.current?.focus({ preventScroll: true })}>
              <Keyboard className="h-4 w-4" aria-hidden="true" />Keyboard
            </button>
          )}
        </div>
      )}
      <div className={full ? "relative min-h-0 flex-1" : "relative overflow-hidden rounded-lg bg-white/5"} style={crop ? { aspectRatio: crop.shape } : undefined}>{src && (
        <img
          src={src}
          alt="The page, live. Tap it to answer."
          draggable={false}
          onPointerDown={live ? (event) => {
            if (event.pointerType !== "touch") field.current?.focus({ preventScroll: true });
            hand.down(event);
          } : undefined}
          onMouseDown={(event) => event.preventDefault()} // or the field would lose the keyboard again
          onPointerMove={hand.move}
          onPointerUp={hand.up}
          onPointerCancel={hand.cancel}
          onWheel={live && full ? hand.wheel : undefined}
          onContextMenu={(event) => event.preventDefault()}
          style={{ touchAction: full ? "none" : "pan-y", WebkitTouchCallout: "none", ...place }}
          // Never letterboxed: a tap is a share of the picture's own box.
          className={`absolute block h-auto select-none ${full ? "inset-0 mx-auto max-h-full w-auto max-w-full rounded-lg ring-1 ring-white/15" : "left-0 top-0 max-w-none"} ${live ? "cursor-default" : "opacity-60"}`}
        />
      )}</div>
      <input
        ref={field}
        aria-label="Type on the page. Escape leaves it."
        type="text" autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} data-1p-ignore data-lpignore="true"
        tabIndex={live ? 0 : -1}
        onFocus={(event) => typed.rest(event.currentTarget)}
        onBlur={(event) => typed.rest(event.currentTarget)}
        onInput={(event) => typed.sync(event.currentTarget, (event.nativeEvent as InputEvent).isComposing)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
          if (event.key === "Escape") {
            event.stopPropagation();
            event.currentTarget.blur();
          } else if (typed.key(event.key)) event.preventDefault();
        }}
        className="pointer-events-none absolute left-0 top-0 h-px w-px opacity-0"
      />
    </div>
  );
}
