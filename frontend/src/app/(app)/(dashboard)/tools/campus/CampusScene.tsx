"use client";

/**
 * The live campus scene (TASK-2119): static SVG art underneath, a flat HTML
 * layer of bot-bar avatars on top (billboarded at projected ground points),
 * pan/zoom on one world transform. Animations start only from live moves and
 * relay pulses and end on their own; an idle campus runs nothing.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Pin } from "lucide-react";
import { BotActivityAvatar } from "@/app/_components/BotActivityAvatar";
import { useBotColors } from "@/app/chat/useBotColors";
import { useStreamingBotIds } from "@/app/chat/stream/useStreamingBotIds";
import { useFailedTurnBots } from "@/app/chat/turns/failedTurnBots";
import { useBotRailUnread } from "@/app/(app)/botRailUnread";
import FloatingBotList from "@/app/(app)/FloatingBotList";
import { useCampusBotCard } from "./useCampusBotCard";
import { useBotRelayPulses } from "@/app/notifications/useBotRelayPulses";
import { useNavigateToBot } from "@/app/useNavigateToBot";
import type { BotSlug } from "@/lib/botSlug";
import { getPalette } from "@/lib/botColorUtils";
import { isOpsApprover } from "@/lib/botTags";
import type { BotRecord } from "@/lib/useBots";
import { CampusArt, type BuildingLook } from "./CampusArt";
import {
  SLOT_W, layoutCampus, project, slotPoint, type Building, type CampusLayout, type ScreenPoint,
} from "./campusLayout";
import { useNavigate } from "react-router-dom";
import { placeWithPlayground, playgroundMoves, type PlaygroundVisit } from "./campusPlayground";
import {
  PLAYGROUND, UNPLACED, botBadges, displayPlace, housePlace, isEviction, placeOf, reasonLabel,
  type BotBadges, type CampusMove, type CampusState, type PlaceId,
} from "./campusModel";
import { playArrive, playCatch, playFlare, playShuffle, playTravel, playWindUp } from "./campusMotion";
import { TOSS_LEAD, planFade, planToss, tossKeyframes, type TossPlan } from "./campusToss";
import { TossStage } from "./campusTossStage";
import { TossSprite } from "./TossSprite";
import { CampusTaskBoard } from "./CampusTaskBoard";
import { placePreview, previewTone } from "./campusPreview";
import { useTaskModalStore } from "@/app/tasks/useTaskModalStore";
import { activateSurface, surfaceDestination, surfaceTooltip } from "./campusNavigation";

const MAX_TOSSES = 6;
const CHIP_MS = 2600;
const CARD_H = 64;

export interface PlacedBot {
  bot: BotRecord;
  place: PlaceId;
  badges: BotBadges | null;
}

/**
 * Every visible bot with the place it's drawn at; unknown to the snapshot =
 * unplaced. A bot with an unopened artifact for the user waits in the
 * Playground (TASK-2190) and goes back to its usual place once it's opened.
 */
export function placeBots(state: CampusState, bots: BotRecord[], playground: PlaygroundVisit | null = null): PlacedBot[] {
  return bots.map((bot) => {
    const entry = state.bots[bot.slug];
    if (!entry) return { bot, place: placeWithPlayground(bot.slug, UNPLACED, playground), badges: null };
    const live = state.liveActive[bot.slug];
    const badges = botBadges(entry, live);
    const place = placeWithPlayground(bot.slug, displayPlace(entry, live), playground);
    // At the lot, "next → …" and "moving in" describe a place it isn't drawn at.
    return { bot, place, badges: place === PLAYGROUND ? { ...badges, next: null, movingIn: false } : badges };
  });
}

export function buildLayout(state: CampusState, placed: PlacedBot[], portrait = false): CampusLayout {
  const counts: Record<PlaceId, number> = {};
  const runtimes = new Set<string>();
  const houseRefs = new Set<string>();
  for (const p of placed) {
    counts[p.place] = (counts[p.place] ?? 0) + 1;
    const entry = state.bots[p.bot.slug];
    for (const id of [p.place, entry ? placeOf(entry.route) : UNPLACED]) {
      if (id.startsWith("runtime:")) runtimes.add(id.slice("runtime:".length));
      if (id.startsWith("house:")) houseRefs.add(id.slice("house:".length));
    }
    if (entry?.assigned) houseRefs.add(entry.assigned);
  }
  const houses = Object.values(state.houses);
  return layoutCampus({
    runtimes: [...runtimes],
    houses,
    strayHouses: [...houseRefs].filter((id) => !state.houses[id]),
    // The cafe is also the production-site entrance, even with no chat bots.
    hasCafe: true,
    hasPlayground: true,
    counts,
  }, portrait);
}

interface Chip { id: number; at: ScreenPoint; text: string; tone: "evict" | "arrive" | "info" }
interface Toss { id: number; sender: string; receiver: string; color: string; style: TossPlan["style"] }

export interface CampusSceneProps {
  state: CampusState;
  bots: BotRecord[];
  onMoves: (listener: (moves: CampusMove[]) => void) => () => void;
  reducedMotion: boolean;
  productionUrl: string | null;
  selectedPlace: PlaceId | null;
  playground?: PlaygroundVisit | null;
  portrait?: boolean;
}

export function CampusScene({ state, bots, onMoves, reducedMotion, productionUrl, selectedPlace, playground = null, portrait = false }: CampusSceneProps) {
  const placed = useMemo(() => placeBots(state, bots, playground), [state, bots, playground]);
  const routerNavigate = useNavigate();
  const layoutKey = useMemo(() => JSON.stringify({
    p: placed.map((p) => p.place).sort(),
    h: Object.values(state.houses).map((h) => [h.id, h.state, h.configured, h.harness]),
    r: placed.map((p) => (state.bots[p.bot.slug] ? placeOf(state.bots[p.bot.slug].route) : "")).sort(),
  }), [placed, state.houses, state.bots]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- layoutKey captures every input
  const layout = useMemo(() => buildLayout(state, placed, portrait), [layoutKey, portrait]);

  // Slot positions per bot (feet point), stable order by name within a place.
  const positions = useMemo(() => {
    const byPlace = new Map<PlaceId, PlacedBot[]>();
    for (const p of placed) {
      if (!layout.byId[p.place]) continue;
      const list = byPlace.get(p.place) ?? [];
      list.push(p);
      byPlace.set(p.place, list);
    }
    const out = new Map<string, ScreenPoint>();
    for (const [place, list] of byPlace) {
      list.sort((a, b) => a.bot.name.localeCompare(b.bot.name));
      list.forEach((p, i) => out.set(p.bot.slug, slotPoint(layout.byId[place], i, list.length)));
    }
    return out;
  }, [placed, layout]);

  const looks = useMemo(() => {
    const out: Record<string, BuildingLook> = {};
    for (const p of placed) out[p.place] = { occupied: true };
    // Private tenants still keep the lights on.
    for (const h of Object.values(state.houses)) if ((h.hidden_tenants ?? 0) > 0) out[housePlace(h.id)] = { occupied: true };
    return out;
  }, [placed, state.houses]);
  const amenitySignY = portrait
    ? Math.min(...layout.buildings.filter((b) => b.kind === "cafe" || b.kind === "playground").map((b) => buildingSignPoint(b).y))
    : undefined;

  const botCard = useCampusBotCard();
  const dismissBotCard = botCard.dismiss;

  // ---- move choreography (FLIP from the last rendered slot) ----------------
  const pendingMoves = useRef(new Map<string, CampusMove>());
  const lastPos = useRef(new Map<string, ScreenPoint>());
  const travelEls = useRef(new Map<string, HTMLElement>());
  const bodyEls = useRef(new Map<string, HTMLElement>());
  const getTaskAuthor = useCallback((id: string) => bodyEls.current.get(id)
    ?.querySelector<HTMLElement>("[data-campus-bot-slug] > span") ?? null, []);
  const flareEls = useRef(new Map<string, HTMLElement>());
  const buildingEls = useRef(new Map<PlaceId, SVGGElement>());
  const running = useRef(new Map<string, Animation[]>());
  /** Building flares and message dots: finite, but settled on hide and cancelled on unmount too. */
  const effects = useRef(new Set<Animation>());
  const track = useCallback((anim: Animation) => {
    effects.current.add(anim);
    const drop = () => { effects.current.delete(anim); };
    anim.finished.then(drop, drop);
    return anim;
  }, []);
  const [chips, setChips] = useState<Chip[]>([]);
  const [notice, setNotice] = useState<{ id: number; text: string } | null>(null);
  const chipSeq = useRef(0);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const reducedRef = useRef(reducedMotion);
  useLayoutEffect(() => { reducedRef.current = reducedMotion; }, [reducedMotion]);

  const addChip = useCallback((chip: Omit<Chip, "id">) => {
    const id = ++chipSeq.current;
    setChips((list) => [...list.slice(-5), { ...chip, id }]);
    const t = setTimeout(() => {
      timers.current.delete(t);
      setChips((list) => list.filter((c) => c.id !== id));
    }, CHIP_MS);
    timers.current.add(t);
  }, []);

  useEffect(() => onMoves((moves) => {
    for (const move of moves) pendingMoves.current.set(move.bot_id, move);
  }), [onMoves]);

  // A bot walking to the Playground (or home after the user opens its artifact)
  // is a move like any other. The first list seen only places bots; it must
  // run before the FLIP effect below, which consumes pending moves.
  const lastSenders = useRef<ReadonlySet<string> | null>(null);
  useLayoutEffect(() => {
    if (!playground) return;
    const before = lastSenders.current;
    lastSenders.current = playground.senders;
    if (!before) return;
    const home = (slug: string) => {
      const entry = state.bots[slug];
      return entry ? displayPlace(entry, state.liveActive[slug]) : UNPLACED;
    };
    for (const move of playgroundMoves(before, playground.senders, home)) pendingMoves.current.set(move.bot_id, move);
  }, [playground, state.bots, state.liveActive]);

  useLayoutEffect(() => {
    const moves = pendingMoves.current;
    const shuffle = moves.size > 0;
    for (const [slug, pos] of positions) {
      const prev = lastPos.current.get(slug);
      const el = travelEls.current.get(slug);
      const body = bodyEls.current.get(slug);
      if (!prev || !el || !body || (prev.x === pos.x && prev.y === pos.y)) continue;
      const move = moves.get(slug);
      if (!move && !shuffle) continue;
      for (const anim of running.current.get(slug) ?? []) anim.cancel();
      const offset = { x: prev.x - pos.x, y: prev.y - pos.y };
      let anims: Animation[];
      if (move) {
        const evict = isEviction(move.reason);
        anims = reducedRef.current ? playArrive(el) : playTravel(el, body, offset, evict);
        const origin = flareEls.current.get(move.from);
        const dest = flareEls.current.get(move.to);
        if (origin) { origin.dataset.tone = evict ? "evict" : "leave"; track(playFlare(origin, evict ? 1100 : 700)); }
        if (dest) { dest.dataset.tone = "arrive"; track(playFlare(dest, 1200)); }
        addChip({ at: prev, text: reasonLabel(move.reason), tone: evict ? "evict" : "info" });
      } else {
        anims = reducedRef.current ? [] : playShuffle(el, offset);
      }
      running.current.set(slug, anims);
      for (const a of anims) a.finished.then(() => running.current.delete(slug), () => {});
    }
    moves.clear();
    lastPos.current = new Map(positions);
  }, [positions, addChip, track]);

  // Finish (not replay) motion when the tab hides; cancel everything on unmount.
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState !== "hidden") return;
      for (const list of running.current.values()) for (const a of list) a.finish();
      for (const a of [...effects.current]) a.finish();
      stage.current?.clear(); // the toss particle canvas goes with its tosses
    };
    document.addEventListener("visibilitychange", onHide);
    const pending = timers.current;
    const anims = running.current;
    const fx = effects.current;
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      for (const t of pending) clearTimeout(t);
      for (const list of anims.values()) for (const a of list) a.cancel();
      for (const a of [...fx]) a.cancel();
      stage.current?.clear();
    };
  }, []);

  // ---- message tosses, from the bot bar's own relay echo (TASK-2435) --------
  const [tosses, setTosses] = useState<Toss[]>([]);
  const tossSeq = useRef(0);
  const positionsRef = useRef(positions);
  const colorMap = useBotColors();
  const colorRef = useRef(colorMap);
  const botsRef = useRef(bots);
  useLayoutEffect(() => {
    positionsRef.current = positions;
    colorRef.current = colorMap;
    botsRef.current = bots;
  }, [positions, colorMap, bots]);
  const fireToss = useCallback((senderSlug: string, receiverSlug: string) => {
    const at = positionsRef.current.get(receiverSlug);
    if (!positionsRef.current.has(senderSlug) || !at || senderSlug === receiverSlug) return;
    const sender = botsRef.current.find((b) => b.slug === senderSlug);
    const color = getPalette(colorRef.current, sender?.color).accentColor;
    // Reduced motion keeps the readable chip as well as the simple fade.
    if (reducedRef.current) addChip({ at, text: `✉ from ${sender?.name ?? senderSlug}`, tone: "info" });
    const id = ++tossSeq.current;
    setTosses((list) => list.length >= MAX_TOSSES ? list : [...list, {
      id, sender: senderSlug, receiver: receiverSlug, color,
      style: reducedRef.current ? "fade" : "plane",
    }]);
  }, [addChip]);
  useEffect(() => {
    // Pulses already showing when the page opened are not replayed.
    const seen = new Map<string, number>(Object.entries(useBotRelayPulses.getState().pulses).map(([slug, p]) => [slug, p.id]));
    return useBotRelayPulses.subscribe((s) => {
      for (const [slug, pulse] of Object.entries(s.pulses)) {
        if ((seen.get(slug) ?? -1) >= pulse.id) continue;
        seen.set(slug, pulse.id);
        if (pulse.kind !== "send" || document.visibilityState !== "visible") continue;
        fireToss(slug, pulse.peer);
      }
    });
  }, [fireToss]);

  // ---- pan / zoom ----------------------------------------------------------
  const viewport = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const view = useRef({ x: 0, y: 0, k: 1 });
  const userMoved = useRef(false);
  /** Above the particle canvas: the flying message, moved with the world. */
  const fxWorld = useRef<HTMLDivElement>(null);
  const apply = useCallback(() => {
    const el = world.current;
    if (!el) return;
    const { x, y, k } = view.current;
    const transform = `translate(${x}px, ${y}px) scale(${k})`;
    const vp = viewport.current;
    if (el.style.transform !== transform) {
      dismissBotCard();
      vp?.dispatchEvent(new Event("campus:camera-moved"));
    }
    el.style.transform = transform;
    // Keep place labels readable/tappable instead of shrinking them with the art.
    el.style.setProperty("--campus-label-boost", viewport.current?.dataset.portrait === "true" ? String(Math.max(1, 1 / k)) : "1");
    if (fxWorld.current) {
      fxWorld.current.style.transform = el.style.transform;
      // Zoomed out (a phone's fit is about 0.35×), the message keeps a readable on-screen size.
      fxWorld.current.style.setProperty("--toss-boost", String(Math.min(2.4, Math.max(1, 0.8 / k)).toFixed(2)));
    }
  }, [dismissBotCard]);
  // Latest bounds, read at fit time. Auto-fit follows the building set and
  // the viewport size, not every lawn change: a move must not shift the world.
  const boundsRef = useRef(layout.bounds);
  useLayoutEffect(() => { boundsRef.current = layout.bounds; }, [layout.bounds]);
  const fit = useCallback(() => {
    const vp = viewport.current;
    if (!vp) return;
    const { minX, minY, maxX, maxY } = boundsRef.current;
    const top = 0;
    const w = vp.clientWidth, h = Math.max(1, vp.clientHeight - 56 - top);
    // Reserve a control strip; even a large pool fits without cropping locations.
    const k = Math.min(1.25, w / (maxX - minX), h / (maxY - minY));
    view.current = { k, x: (w - (maxX - minX) * k) / 2 - minX * k, y: top + (h - (maxY - minY) * k) / 2 - minY * k };
    apply();
  }, [apply]);
  const buildingSet = layout.buildings.map((b) => b.id).join("|");
  useLayoutEffect(() => {
    userMoved.current = false;
    fit();
  }, [fit, portrait]);
  useLayoutEffect(() => {
    if (!userMoved.current) fit();
  }, [fit, buildingSet]);
  useEffect(() => {
    const vp = viewport.current;
    if (!vp || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => { if (!userMoved.current) fit(); });
    ro.observe(vp);
    return () => ro.disconnect();
  }, [fit]);

  const zoomAt = useCallback((factor: number, cx: number, cy: number) => {
    const v = view.current;
    const k = Math.max(0.05, Math.min(2.5, v.k * factor));
    const f = k / v.k;
    view.current = { k, x: cx - (cx - v.x) * f, y: cy - (cy - v.y) * f };
    userMoved.current = true;
    apply();
  }, [apply]);

  useEffect(() => {
    const vp = viewport.current;
    if (!vp) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = vp.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey || Math.abs(e.deltaY) > Math.abs(e.deltaX) * 2) {
        zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
      } else {
        view.current = { ...view.current, x: view.current.x - e.deltaX, y: view.current.y - e.deltaY };
        userMoved.current = true;
        apply();
      }
    };
    vp.addEventListener("wheel", onWheel, { passive: false });
    return () => vp.removeEventListener("wheel", onWheel);
  }, [zoomAt, apply]);

  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const dragDistance = useRef(0);
  const pinchDist = useRef(0);
  const onPointerDown = (e: React.PointerEvent) => {
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 1) dragDistance.current = 0;
    if (pointers.current.size === 2) {
      dismissBotCard();
      const [a, b] = [...pointers.current.values()];
      pinchDist.current = Math.hypot(a.x - b.x, a.y - b.y);
    }
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    const next = { x: e.clientX, y: e.clientY };
    pointers.current.set(e.pointerId, next);
    if (pointers.current.size === 1) {
      const dx = next.x - prev.x, dy = next.y - prev.y;
      dragDistance.current += Math.abs(dx) + Math.abs(dy);
      if (dragDistance.current < 6) return;
      if (!viewport.current?.hasPointerCapture(e.pointerId)) viewport.current?.setPointerCapture(e.pointerId);
      view.current = { ...view.current, x: view.current.x + dx, y: view.current.y + dy };
      userMoved.current = true;
      apply();
    } else if (pointers.current.size === 2) {
      dragDistance.current = 99;
      const [a, b] = [...pointers.current.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const r = viewport.current!.getBoundingClientRect();
      if (pinchDist.current > 0) zoomAt(dist / pinchDist.current, (a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top);
      pinchDist.current = dist;
    }
  };
  const onPointerEnd = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinchDist.current = 0;
  };
  // A drag that ends over a button must not click it.
  const onClickCapture = (e: React.MouseEvent) => {
    // Portaled popups (backdrop included) bubble here through React but are not in the map's DOM.
    if (!(e.target instanceof Node) || !e.currentTarget.contains(e.target)) return;
    if (e.detail > 0 && dragDistance.current >= 6) {
      e.stopPropagation();
      e.preventDefault();
    }
  };

  // ---- toss playback ---------------------------------------------------------
  const stage = useRef<TossStage | null>(null);
  const startToss = useCallback((el: HTMLElement | null, toss: Toss) => {
    if (!el || el.dataset.started) return;
    el.dataset.started = "1";
    const done = () => setTosses((list) => list.filter((t) => t.id !== toss.id));
    const a = positionsRef.current.get(toss.sender);
    const b = positionsRef.current.get(toss.receiver);
    const host = viewport.current;
    if (!a || !b || !host) { done(); return; }
    // From head to head: the avatar sits at the top of its card.
    const head = (p: ScreenPoint) => ({ x: p.x, y: p.y - CARD_H + 22 });
    const plan = toss.style === "fade" ? planFade(head(a), head(b)) : planToss(head(a), head(b));
    const anim = track(el.animate(tossKeyframes(plan), { duration: plan.total, easing: "linear", fill: "forwards" }));
    anim.finished.then(done, done);
    if (toss.style === "fade") return;
    const senderBody = bodyEls.current.get(toss.sender);
    if (senderBody) track(playWindUp(senderBody, TOSS_LEAD));
    stage.current ??= new TossStage(host, () => view.current);
    stage.current.add(plan, anim, (beat) => {
      if (beat.kind !== "catch") return;
      const body = bodyEls.current.get(toss.receiver);
      if (body) track(playCatch(body));
    });
  }, [track]);

  // ---- avatars -------------------------------------------------------------
  const streaming = useStreamingBotIds();
  const failed = useFailedTurnBots((s) => s.failed);
  const unread = useBotRailUnread((s) => s.unread);
  const navigate = useNavigateToBot();
  const activateBuilding = (id: PlaceId) => {
    const destination = surfaceDestination(state, id, productionUrl);
    activateSurface(destination, {
      effect: () => {
        const building = buildingEls.current.get(id);
        if (building && !reducedMotion) {
          track(building.animate(
            [{ transform: "scale(1)" }, { transform: "scale(0.96)", offset: 0.3 }, { transform: "scale(1)" }],
            { duration: 220, easing: "ease-out" },
          ));
        }
        const flare = flareEls.current.get(id);
        if (flare) { flare.dataset.tone = "arrive"; track(playFlare(flare, 240)); }
        setNotice(null);
      },
      open: (url, target, features) => { window.open(url, target, features); },
      navigate: (path) => { routerNavigate(path); },
      notice: (text) => {
        const seq = ++chipSeq.current;
        setNotice({ id: seq, text });
        const timer = setTimeout(() => {
          timers.current.delete(timer);
          setNotice((current) => current?.id === seq ? null : current);
        }, 3200);
        timers.current.add(timer);
      },
    });
  };
  // Stable handlers so the memoised CampusArt really skips re-renders when
  // only avatars, chips or the camera change (TASK-2228).
  const activateRef = useRef(activateBuilding);
  useLayoutEffect(() => { activateRef.current = activateBuilding; });
  const onArtActivate = useCallback((id: PlaceId) => activateRef.current(id), []);
  const artBuildingRef = useCallback((id: PlaceId, el: SVGGElement | null) => {
    if (el) buildingEls.current.set(id, el); else buildingEls.current.delete(id);
  }, []);

  return (
    <>
    <div
      ref={viewport}
      data-portrait={portrait}
      className="campus-viewport relative h-full w-full overflow-hidden rounded-[var(--radius-lg)] select-none"
      style={{ touchAction: "none" }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onClickCapture={onClickCapture}
    >
      <div ref={world} className="absolute left-0 top-0 origin-top-left">
        <CampusArt layout={layout} looks={looks} paths={layout.paths} portrait={portrait} onActivate={onArtActivate}
          buildingRef={artBuildingRef} />

        {layout.board && (
          <CampusTaskBoard board={layout.board} getAuthor={getTaskAuthor} reducedMotion={reducedMotion} />
        )}

        {layout.buildings.map((b) => (
          <BuildingOverlay key={b.id} b={b}
            count={b.id === PLAYGROUND ? playground?.unopened ?? null : placed.filter((p) => p.place === b.id).length}
            preview={signPreview(state, b.id)}
            action={surfaceTooltip(state, b.id, surfaceDestination(state, b.id, productionUrl))}
            signY={b.kind === "cafe" || b.kind === "playground" ? amenitySignY : undefined}
            selected={selectedPlace === b.id} onSelect={() => activateBuilding(b.id)}
            flareRef={(el) => { if (el) flareEls.current.set(b.id, el); else flareEls.current.delete(b.id); }} />
        ))}

        {[...placed].filter((p) => positions.has(p.bot.slug))
          .sort((a, b) => positions.get(a.bot.slug)!.y - positions.get(b.bot.slug)!.y)
          .map((p, i) => {
            const pos = positions.get(p.bot.slug)!;
            const palette = getPalette(colorMap, p.bot.color);
            const busy = streaming.has(p.bot.slug);
            return (
              <div key={p.bot.slug} data-campus-bot-slot className="absolute left-0 top-0" style={{
                transform: `translate(${pos.x - SLOT_W / 2}px, ${pos.y - CARD_H}px)`, width: SLOT_W, zIndex: 10 + i,
              }}>
                <div ref={(el) => { if (el) travelEls.current.set(p.bot.slug, el); else travelEls.current.delete(p.bot.slug); }}>
                  <div ref={(el) => { if (el) bodyEls.current.set(p.bot.slug, el); else bodyEls.current.delete(p.bot.slug); }}
                    className="origin-bottom">
                    <button
                      type="button"
                      data-campus-bot-slug={p.bot.slug}
                      onPointerEnter={botCard.onPointerEnter}
                      onPointerLeave={botCard.onPointerLeave}
                      onPointerDown={(e) => { botCard.longPress.down(e); }}
                      onPointerMove={(e) => botCard.longPress.move(e)}
                      onPointerUp={(e) => { botCard.longPress.up(e); }}
                      onPointerCancel={() => botCard.longPress.cancel()}
                      onContextMenu={(e) => { if (botCard.longPress.active || botCard.longPress.fired) e.preventDefault(); }}
                      onKeyDown={botCard.onKeyDown}
                      onClick={(e) => {
                        if (e.detail > 0 && botCard.longPress.consumeClick()) return;
                        dismissBotCard();
                        navigate(p.bot.slug as BotSlug);
                      }}
                      className="campus-bot-trigger group flex w-full flex-col items-center gap-1 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]"
                      aria-label={`${p.bot.name}${busy ? ", working" : ""} — open chat`}
                      aria-keyshortcuts="Shift+F10"
                    >
                      <span className="relative inline-flex rounded-full transition-transform duration-150 group-hover:scale-110">
                        <BotActivityAvatar slug={p.bot.slug} avatar={p.bot.avatar} avatarRender={p.bot.avatar_render}
                          palette={palette} size="xl" busy={busy} failed={!!failed[p.bot.slug]}
                          opsApprover={isOpsApprover(p.bot)} unread={!!unread[p.bot.slug]} />
                        {p.badges?.pinned && (
                          <span aria-label="pinned to its house" className="absolute -right-1 -top-1 z-20 flex h-4 w-4 items-center justify-center rounded-full bg-amber-400/90 text-slate-900 ring-2 ring-slate-950">
                            <Pin className="h-2.5 w-2.5" />
                          </span>
                        )}
                      </span>
                      <span className="max-w-full truncate rounded-full bg-slate-950/80 px-1.5 py-px text-caption font-medium leading-tight text-white/90 ring-1 ring-white/10">
                        {p.bot.name}
                      </span>
                      <BadgeRow badges={p.badges} layout={layout} />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}

        {chips.map((c) => (
          <div key={c.id} className="campus-chip pointer-events-none absolute left-0 top-0 z-[900]" data-tone={c.tone}
            style={{ transform: `translate(${c.at.x}px, ${c.at.y - CARD_H - 18}px) translateX(-50%)` }}>
            {c.text}
          </div>
        ))}

      </div>

      {/* The flying messages ride above the particle canvas, on the world's transform. */}
      <div ref={fxWorld} aria-hidden className="pointer-events-none absolute left-0 top-0 z-[970] origin-top-left">
        {tosses.map((t) => (
          <span key={t.id} ref={(el) => startToss(el, t)} className="campus-toss absolute left-0 top-0" style={{ opacity: 0 }}>
            <TossSprite style={t.style} accent={t.color} />
          </span>
        ))}
      </div>

      <div role="status" aria-live="polite" className="pointer-events-none absolute left-3 right-16 top-3 z-[1000]">
        {notice && <span key={notice.id} className="inline-block rounded-lg border border-white/20 bg-slate-950/95 px-3 py-2 text-body text-white">{notice.text}</span>}
      </div>
      <div className="absolute bottom-2 right-3 z-[1000] flex gap-2"
        onPointerDown={(e) => { dragDistance.current = 0; e.stopPropagation(); }}>
        <ZoomButton label="Zoom in" onClick={() => { const r = viewport.current!.getBoundingClientRect(); zoomAt(1.25, r.width / 2, r.height / 2); }}>+</ZoomButton>
        <ZoomButton label="Zoom out" onClick={() => { const r = viewport.current!.getBoundingClientRect(); zoomAt(0.8, r.width / 2, r.height / 2); }}>−</ZoomButton>
        <ZoomButton label="Fit campus" onClick={() => { userMoved.current = false; fit(); }}>⤢</ZoomButton>
      </div>
    </div>
    <FloatingBotList anchored={{ card: botCard.card, onDismiss: botCard.onDismiss }} />
    </>
  );
}

function ZoomButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick}
      className="touch-target flex h-11 w-11 items-center justify-center rounded-full border border-white/15 bg-slate-950/80 text-base text-white/80 hover:bg-slate-900 hover:text-white">
      {children}
    </button>
  );
}

function placeName(id: PlaceId, layout: CampusLayout): string {
  return layout.byId[id]?.label ?? id.replace(/^(house|runtime):/, "");
}

function BadgeRow({ badges, layout }: { badges: BotBadges | null; layout: CampusLayout }) {
  if (!badges) return null;
  const items: Array<{ text: string; tone: string; title: string }> = [];
  if (badges.movingIn) items.push({ text: "moving in", tone: "next", title: "Assigned here; the current turn finishes where it started" });
  if (badges.fallbackFrom) items.push({ text: `${badges.fallbackFrom.toUpperCase()} down`, tone: "warn", title: `${badges.fallbackFrom} is down: new turns run here instead` });
  if (badges.next) items.push({ text: `next → ${placeName(badges.next, layout)}`, tone: "next", title: "The running turn stays here; the next turn goes there" });
  if (badges.unknown) items.push({ text: "?", tone: "unknown", title: "Exact location can't be read right now" });
  if (!items.length) return null;
  return (
    <span className="flex max-w-[120px] flex-wrap justify-center gap-0.5">
      {items.map((b) => (
        <span key={b.text} title={b.title} className="campus-badge" data-tone={b.tone}>{b.text}</span>
      ))}
    </span>
  );
}

/** The chip a house sign shows while its preview runs: its task, else "preview". */
function signPreview(state: CampusState, place: PlaceId): SignPreview | null {
  const p = placePreview(state, place);
  if (!p || p.shared) return null;
  const tone = previewTone(p);
  if (tone !== "live" && tone !== "starting") return null;
  const serving = p.preview && p.preview !== "unknown" ? p.preview : null;
  return { text: serving?.task ?? "preview", tone, task: serving?.task ?? undefined };
}

type SignPreview = { text: string; tone: "live" | "starting"; task?: string };

function buildingSignPoint(b: Building): ScreenPoint {
  const roof = b.kind === "mansion" ? 2.6 + 3.2 : b.kind === "house" ? 1.8 + 0.6 : b.kind === "playground" ? 2.6 : 0.9;
  return project(b.x + b.w / 2, b.y + b.d / 2, b.h + roof);
}

function BuildingOverlay({ b, count, preview, action, selected, onSelect, flareRef, signY }: {
  /** Bots here; for the Playground, unopened artifacts (null: not loaded). */
  b: Building; count: number | null; preview: SignPreview | null;
  action: string;
  selected: boolean; onSelect: () => void; flareRef: (el: HTMLElement | null) => void;
  signY?: number;
}) {
  const lot = b.kind === "playground";
  const counted = count === null ? "" : lot
    ? `${count} unopened ${count === 1 ? "thing" : "things"} for you`
    : `${count} ${count === 1 ? "bot" : "bots"}`;
  const top = buildingSignPoint(b);
  const centre = project(b.x + b.w / 2, b.y + b.d / 2, b.h / 2);
  const openTask = useTaskModalStore((s) => s.openTask);
  const task = preview?.task;
  const tone = b.state === "down" ? "down" : b.state === "unknown" ? "unknown" : b.state === "recreating" ? "recreating" : "up";
  return (
    <>
      <span ref={flareRef} aria-hidden className="campus-flare pointer-events-none absolute left-0 top-0"
        style={{ transform: `translate(${centre.x}px, ${centre.y}px) translate(-50%, -50%)`, opacity: 0, width: b.w * 34, height: b.w * 26 }} />
      {/* Sign and task tag are sibling buttons so the tag is its own control. */}
      <div
        className="campus-sign-group absolute left-0 top-0 z-[800]"
        data-kind={b.kind}
        style={{ transform: `translate(${top.x}px, ${signY ?? top.y}px) translate(-50%, -100%) scale(var(--campus-label-boost, 1))`, transformOrigin: "bottom center" }}
      >
      <button
        type="button"
        onClick={onSelect}
        title={action}
        aria-label={`${b.label}: ${action.split("\n")[0]}. ${counted ? `${counted}, ` : ""}${tone}${preview ? `, preview ${preview.tone === "live" ? "live" : "starting"}${preview.text !== "preview" ? ` for ${preview.text}` : ""}` : ""}`}
        className="campus-sign"
        data-kind={b.kind}
        data-selected={selected || undefined}
      >
        <span className="campus-sign-dot" data-tone={tone} />
        <span className="font-semibold">{b.label}</span>
        {lot
          ? count !== null && <span className="campus-sign-gift" data-unopened={count > 0 || undefined} aria-hidden><span className="campus-sign-gift-icon">🎁 </span>{count}</span>
          : <span className="text-white/55">{count}</span>}
        {preview && !task && <span className="campus-sign-preview" data-tone={preview.tone} aria-hidden>▶ {preview.text}</span>}
      </button>
      {preview && task && (
        <button type="button" className="campus-sign campus-sign-task" onClick={() => openTask(task)}
          aria-label={`Open ${task}`} title={`Open ${task}`}>
          <span className="campus-sign-preview" data-tone={preview.tone}>▶ {task}</span>
        </button>
      )}
      </div>
    </>
  );
}
