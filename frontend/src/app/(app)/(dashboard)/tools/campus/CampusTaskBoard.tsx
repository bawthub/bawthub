import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { useTaskModalStore } from "@/app/tasks/useTaskModalStore";
import { PopupShell } from "@/lib/ui/PopupShell";
import type { CampusNote, CampusTaskSnapshot, CampusTaskTell } from "@/lib/taskCampus";
import { TASK_STATUS_INFO } from "@/lib/taskStatuses";
import { planToss, tossKeyframes } from "./campusToss";
import { BOARD, project, type BoardPlacement, type ScreenPoint } from "./campusLayout";
import { TossSprite } from "./TossSprite";
import { useCampusTaskFeed } from "./useCampusTaskFeed";

const isOnMap = (r: DOMRect, host: DOMRect) => r.left < host.right && r.right > host.left && r.top < host.bottom && r.bottom > host.top;

/** Post-its the board face holds at map scale; the popup lists every note. */
export const BOARD_COLS = 4;
export const BOARD_ROWS = 3;
export const BOARD_SLOTS = BOARD_COLS * BOARD_ROWS;

/** Post-it paper by status, so the board reads at a glance without text. */
const NOTE_COLOR: Record<string, string> = {
  IN_PROGRESS: "#ffe36e",
  QUEUED: "#f3ead2",
  WAITING: "#9fd3f7",
  BLOCKED: "#f59a8b",
  REVIEW: "#b7e59a",
  BUG: "#f38fb6",
};
export const noteColor = (status: string) => NOTE_COLOR[status] ?? "#f3ead2";

type Pt = ScreenPoint;
const pts = (list: Pt[]) => list.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");

/** A quad on the board face (the +y side): a along the width, z up. */
function faceQuad(b: BoardPlacement, a0: number, a1: number, z0: number, z1: number, lift = 0.02): Pt[] {
  const y = b.y + lift;
  return [project(b.x + a0, y, z0), project(b.x + a1, y, z0), project(b.x + a1, y, z1), project(b.x + a0, y, z1)];
}

function slotQuad(b: BoardPlacement, i: number): Pt[] {
  const col = i % BOARD_COLS, row = Math.floor(i / BOARD_COLS);
  const cellW = (BOARD.w - 0.3) / BOARD_COLS, cellH = (BOARD.top - BOARD.bottom - 0.25) / BOARD_ROWS;
  const a0 = 0.15 + col * cellW + 0.08, z1 = BOARD.top - 0.12 - row * cellH - 0.06;
  return faceQuad(b, a0, a0 + cellW - 0.16, z1 - cellH + 0.12, z1, 0.04);
}

/** The cork board on two posts, drawn in the campus projection. */
function BoardArt({ board, notes }: { board: BoardPlacement; notes: CampusNote[] }) {
  const { w, bottom, top } = BOARD;
  const post = (a: number) => [project(board.x + a, board.y + 0.1, 0), project(board.x + a, board.y + 0.1, top + 0.1)];
  const [l0, l1] = post(0.25), [r0, r1] = post(w - 0.25);
  const shadow = [project(board.x - 0.2, board.y + 0.1), project(board.x + w + 0.2, board.y + 0.1), project(board.x + w + 0.5, board.y + 0.9), project(board.x + 0.1, board.y + 0.9)];
  const frame = faceQuad(board, 0, w, bottom, top);
  const cork = faceQuad(board, 0.12, w - 0.12, bottom + 0.12, top - 0.12, 0.03);
  const ledge = [project(board.x - 0.05, board.y - 0.12, top + 0.02), project(board.x + w + 0.05, board.y - 0.12, top + 0.02),
    project(board.x + w + 0.05, board.y + 0.18, top + 0.02), project(board.x - 0.05, board.y + 0.18, top + 0.02)];
  return (
    <>
      <polygon points={pts(shadow)} fill="#0b1220" opacity={0.35} />
      <line x1={l0.x} y1={l0.y} x2={l1.x} y2={l1.y} stroke="#5a3a24" strokeWidth={4} strokeLinecap="round" />
      <line x1={r0.x} y1={r0.y} x2={r1.x} y2={r1.y} stroke="#5a3a24" strokeWidth={4} strokeLinecap="round" />
      <polygon points={pts(frame)} fill="#8a5634" stroke="#3e2419" strokeWidth={1} />
      <polygon points={pts(cork)} fill="#b98a5a" />
      <polygon points={pts(ledge)} fill="#6b4028" />
      {/* Every slot's geometry, filled or not: a new note's flight lands on its own slot. */}
      {Array.from({ length: BOARD_SLOTS }, (_, i) => (
        <polygon key={i} data-slot={i} points={pts(slotQuad(board, i))} fill="none" />
      ))}
      {notes.slice(0, BOARD_SLOTS).map((note, i) => {
        const quad = slotQuad(board, i);
        const pin = { x: (quad[2].x + quad[3].x) / 2, y: (quad[2].y + quad[3].y) / 2 + 2 };
        return (
          <g key={note.id} data-note={note.id}>
            <polygon points={pts(quad)} fill={noteColor(note.status)} stroke="#3a2a1a" strokeOpacity={0.35} strokeWidth={0.6} />
            <polygon className="campus-note-shine" points={pts(quad)} fill="#fffcda" stroke="#fff1a3" strokeWidth={1.5} opacity={0} />
            <circle cx={pin.x} cy={pin.y} r={1.7} fill="#b3302a" />
          </g>
        );
      })}
    </>
  );
}

/**
 * The campus Task Board (TASK-2611): an object in the world, drawn with the
 * buildings' projection, so it pans, zooms and sits in depth with the scene.
 * Post-its are small coloured shapes; clicking the board (or its sign, the
 * keyboard control) opens the readable list in the shared popup shell.
 */
export function CampusTaskBoard({ board, getAuthor, reducedMotion }: {
  board: BoardPlacement;
  getAuthor: (id: string) => HTMLElement | null;
  reducedMotion: boolean;
}) {
  const { data, error } = useCampusTaskFeed();
  const [open, setOpen] = useState(false);
  const [notes, setNotes] = useState<CampusNote[]>([]);
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const latest = useRef(data);
  const handled = useRef<CampusTaskSnapshot | undefined>(undefined);
  const art = useRef<SVGGElement>(null);
  const sign = useRef<HTMLButtonElement>(null);
  const sprite = useRef<HTMLSpanElement>(null);
  const animation = useRef<Animation | null>(null);
  const pulseId = useRef<string | null>(null);
  const taskOpen = useTaskModalStore((s) => s.taskId);

  // The flight sprite moves in viewport pixels, above the world transform.
  // Resolve the map viewport from the board's own DOM: on the first commit the
  // ancestor's ref is not attached yet when this child effect runs.
  useLayoutEffect(() => { setHost(art.current?.closest<HTMLDivElement>(".campus-viewport") ?? null); }, []);

  // Reconcile to the most recent snapshot after the one bounded effect. The
  // note's exact position and identity stay pinned during that effect only.
  useLayoutEffect(() => {
    latest.current = data;
    if (!data || handled.current === data) return;
    handled.current = data;
    if (animation.current) {
      if (data.tells.length === 0) animation.current.cancel(); // quiet resync, or no longer eligible
      return;
    }
    const area = host?.getBoundingClientRect();
    const face = art.current;
    const motion = sprite.current;
    const findNote = (id: string) => [...(face?.querySelectorAll<SVGGElement>("[data-note]") ?? [])].find((el) => el.dataset.note === id);
    if (!area || !face || !motion || taskOpen || open || document.visibilityState !== "visible") {
      setNotes(data.notes);
      return;
    }
    const boardRect = face.getBoundingClientRect();
    type Effect = { tell: CampusTaskTell; from: DOMRect; to: DOMRect; el: SVGGElement | undefined };
    const effect = data.tells.flatMap((tell): Effect[] => {
      const src = getAuthor(tell.actor)?.getBoundingClientRect();
      if (!src || !isOnMap(src, area)) return [];
      if (tell.kind === "create") {
        const rank = data.notes.findIndex((note) => note.id === tell.taskId);
        if (rank < 0 || rank >= BOARD_SLOTS || !isOnMap(boardRect, area)) return [];
        const slot = face.querySelector<SVGPolygonElement>(`[data-slot="${rank}"]`)?.getBoundingClientRect();
        return [{ tell, from: src, to: slot ?? boardRect, el: undefined }];
      }
      const el = findNote(tell.taskId);
      const dest = el?.getBoundingClientRect();
      if (!el || !dest || !isOnMap(dest, area)) return [];
      return [{ tell, from: src, to: dest, el }];
    })[0];
    if (!effect) { setNotes(data.notes); return; }
    const { tell, from, to, el } = effect;
    if (reducedMotion) {
      if (tell.kind !== "close") pulseId.current = tell.taskId;
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setNotes(data.notes);
      return;
    }
    const point = (r: DOMRect): ScreenPoint => ({ x: r.left + r.width / 2 - area.left, y: r.top + r.height / 2 - area.top });
    let playing: Animation;
    if (tell.kind === "close" && el) {
      playing = el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 230, fill: "forwards" });
    } else {
      motion.dataset.kind = tell.kind;
      const plan = planToss(point(from), point(to));
      playing = motion.animate(tossKeyframes(plan), { duration: plan.total });
    }
    animation.current = playing;
    const settle = (landed: boolean) => {
      if (animation.current !== playing) return;
      animation.current = null;
      playing.cancel();
      const finalNotes = latest.current?.notes ?? data.notes;
      if (landed && tell.kind === "update" && finalNotes.some((note) => note.id === tell.taskId)) {
        const flash = el?.querySelector(".campus-note-shine")?.animate([{ opacity: 0.95 }, { opacity: 0 }], { duration: 220 });
        if (flash) {
          animation.current = flash;
          const reconcile = () => {
            if (animation.current !== flash) return;
            animation.current = null;
            setNotes(latest.current?.notes ?? data.notes);
          };
          flash.finished.then(reconcile, reconcile);
          return;
        }
      }
      if (landed && tell.kind === "create") pulseId.current = tell.taskId;
      setNotes(finalNotes);
    };
    playing.finished.then(() => settle(true), () => settle(false));
  }, [data, getAuthor, host, open, reducedMotion, taskOpen]);

  useLayoutEffect(() => {
    const cancel = () => animation.current?.cancel();
    host?.addEventListener("campus:camera-moved", cancel);
    return () => host?.removeEventListener("campus:camera-moved", cancel);
  }, [host]);

  useLayoutEffect(() => {
    if (reducedMotion || taskOpen || open) animation.current?.cancel();
  }, [reducedMotion, taskOpen, open]);

  useLayoutEffect(() => () => {
    const playing = animation.current;
    animation.current = null;
    playing?.cancel();
  }, []);

  useLayoutEffect(() => {
    const id = pulseId.current;
    pulseId.current = null;
    if (!id) return;
    const note = [...(art.current?.querySelectorAll<SVGGElement>("[data-note]") ?? [])].find((el) => el.dataset.note === id);
    const pulse = note?.querySelector(".campus-note-shine")?.animate([{ opacity: 0.95 }, { opacity: 0 }], { duration: 260, easing: "ease-out" });
    return () => pulse?.cancel();
  }, [notes]);

  const label = project(board.x + BOARD.w / 2, board.y, BOARD.top + 0.35);
  const count = notes.length;
  return (
    <>
      <svg aria-hidden className="campus-board-art absolute left-0 top-0 overflow-visible" width={1} height={1}>
        <g ref={art} data-campus-board className="campus-board" onClick={() => {
          // The popup returns focus to whatever was focused on open: make that the sign.
          sign.current?.focus({ preventScroll: true });
          setOpen(true);
        }}>
          <BoardArt board={board} notes={notes} />
        </g>
      </svg>
      <div className="absolute left-0 top-0 z-[800]"
        style={{ transform: `translate(${label.x}px, ${label.y}px) translate(-50%, -100%) scale(var(--campus-label-boost, 1))`, transformOrigin: "bottom center" }}>
        <button ref={sign} type="button" className="campus-sign" aria-haspopup="dialog" aria-expanded={open}
          aria-label={`Task Board, ${count} open ${count === 1 ? "task" : "tasks"}`} onClick={() => setOpen(true)}>
          <span className="campus-sign-dot" data-tone="up" />
          Task Board
          <span className="campus-board-count" aria-hidden>{count}</span>
        </button>
      </div>
      {host && createPortal(
        <span ref={sprite} aria-hidden className="campus-toss campus-note-flight" style={{ opacity: 0 }}>
          <TossSprite style="plane" accent="#fff19a" taskNote />
        </span>, host)}
      {open && (
        <PopupShell labelledBy="campus-task-board-title" onClose={() => setOpen(false)} presentation="workspace" stopPointerDown
          zClassName="z-[1000]" overlayClassName="bg-slate-950/75 backdrop-blur-sm"
          panelClassName="campus-board-popup flex flex-col border-white/10 bg-[#3c291f] text-[#fff1d8] @sm:max-w-lg">
          <div className="campus-board-popup-header">
            <div>
              <h2 id="campus-task-board-title">Task Board</h2>
              <p>Open tasks · most recently updated first</p>
            </div>
            <button type="button" className="campus-board-popup-close" aria-label="Close Task Board" onClick={() => setOpen(false)}>
              <X size={18} aria-hidden />
            </button>
          </div>
          {notes.length ? (
            <ol className="campus-board-popup-notes" aria-label="Open tasks">
              {notes.map((note) => (
                <li key={note.id}>
                  <button type="button" className="campus-note" style={{ background: noteColor(note.status) }}
                    onClick={() => useTaskModalStore.getState().openTask(note.id)}>
                    <span className="campus-note-id">{note.shortId}</span>
                    <span className="campus-note-title">{note.title}</span>
                    <span className="campus-note-status">{TASK_STATUS_INFO[note.status].label}</span>
                  </button>
                </li>
              ))}
            </ol>
          ) : (
            <p className="campus-board-popup-empty" role="status">{error ? "Task Board unavailable" : data ? "No open tasks" : "Loading open tasks…"}</p>
          )}
        </PopupShell>
      )}
    </>
  );
}
