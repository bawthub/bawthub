"use client";

/**
 * Live campus state (TASK-2119). Reads the snapshot once, then follows the
 * relayed `bot_location_changed` / `house_state_changed` frames from the app's
 * one unified stream; no second subscription, timer or poll.
 *
 * Recovery is event-driven: a seq gap (live or across the snapshot handoff),
 * a buffer overflow, a stream reconnect or a bot profile change refetches the
 * snapshot, single-flight. Until a complete snapshot lands the status says
 * so ("stale" / "degraded"), and a failed recovery keeps that knowledge: the
 * next applied frame retries instead of quietly reading as Live.
 *
 * Turn start/end comes from the same streaming set the bot rail reads, as
 * edges against the set seen when the first snapshot was requested. The
 * snapshot's own `active` stays authoritative until a real start/end edge
 * replaces it, so a rail set that is still hydrating can't move a running
 * turn. Edges seen while a snapshot is in flight are buffered beside the
 * frames and replayed in arrival order, so a start keeps the route it began on.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useStreamingBotIds } from "@/app/chat/stream/useStreamingBotIds";
import { EMPTY_CAMPUS, applyEvent, parseCampusEvent, setTurnActive, snapshotHandoff, type CampusEvent, type CampusMove, type CampusSnapshot, type CampusState, type TurnEdge } from "./campusModel";
import { onAppEvent } from "@/lib/appEvents";

export type CampusStatus = "loading" | "live" | "stale" | "degraded" | "unavailable" | "error";

export interface CampusSource {
  /** Snapshot reader; tests swap this out. */
  fetchSnapshot: () => Promise<CampusSnapshot | null>;
}

export async function fetchCampusSnapshot(): Promise<CampusSnapshot | null> {
  const res = await fetch("/api/chat/proxy/v1/campus", { cache: "no-store" });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Campus snapshot failed (${res.status})`);
  return (await res.json()) as CampusSnapshot;
}

const LIVE_SOURCE: CampusSource = { fetchSnapshot: fetchCampusSnapshot };

export interface UseCampus {
  state: CampusState;
  status: CampusStatus;
  /** Load again after the first load failed. */
  retry: () => void;
  /** Subscribe to animatable moves; returns the unsubscribe. */
  onMoves: (listener: (moves: CampusMove[]) => void) => () => void;
  /** Feed one event as if it came off the stream (tests). */
  inject: (event: CampusEvent) => void;
}

const BUFFER_LIMIT = 256;
/** Back-to-back refetches allowed for one recovery before waiting for the next frame. */
const MAX_IMMEDIATE_RETRIES = 3;

function pageVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState === "visible";
}

export function useCampus(source: CampusSource = LIVE_SOURCE): UseCampus {
  const [state, setState] = useState<CampusState>(EMPTY_CAMPUS);
  const [status, setStatus] = useState<CampusStatus>("loading");
  const stateRef = useRef<CampusState>(EMPTY_CAMPUS);
  const bufferRef = useRef<CampusEvent[]>([]);
  const overflowRef = useRef(false);
  const loadingRef = useRef(false);
  const reloadAgainRef = useRef(false);
  /** The shown state is known to be incomplete until a clean snapshot lands. */
  const needsReconcileRef = useRef(false);
  const listenersRef = useRef(new Set<(moves: CampusMove[]) => void>());
  const sourceRef = useRef(source);
  useLayoutEffect(() => { sourceRef.current = source; }, [source]);

  // Turn edges are measured against this set (reset at each snapshot install).
  const streaming = useStreamingBotIds();
  const streamingRef = useRef(streaming);
  useLayoutEffect(() => { streamingRef.current = streaming; }, [streaming]);
  const turnBaselineRef = useRef<Set<string>>(new Set());
  /** Turn edges seen while a snapshot request is in flight, replayed in order at install. */
  const edgeBufferRef = useRef<TurnEdge[]>([]);

  const commit = useCallback((next: CampusState, moves: CampusMove[]) => {
    stateRef.current = next;
    setState(next);
    if (moves.length) for (const listener of listenersRef.current) listener(moves);
  }, []);

  const reload = useCallback(async () => {
    if (loadingRef.current) {
      reloadAgainRef.current = true;
      return;
    }
    loadingRef.current = true;
    let attempts = 0;
    try {
      do {
        reloadAgainRef.current = false;
        attempts += 1;
        // Turn edges that happen while the request is in flight may postdate
        // the server's read: buffer them (the streaming effect below) and
        // replay them in order with the buffered frames. Before the first
        // install, edges count from the set seen at request time.
        if (!stateRef.current.loaded) turnBaselineRef.current = new Set(streamingRef.current);
        edgeBufferRef.current = [];
        const snap = await sourceRef.current.fetchSnapshot();
        if (!snap) {
          setStatus("unavailable");
          break;
        }
        const buffered = bufferRef.current;
        const overflowed = overflowRef.current;
        const edges = edgeBufferRef.current;
        bufferRef.current = [];
        overflowRef.current = false;
        edgeBufferRef.current = [];
        const handoff = snapshotHandoff(stateRef.current, snap, buffered, edges);
        commit(handoff.state, []);
        const incomplete = handoff.gap || overflowed;
        needsReconcileRef.current = incomplete;
        if (handoff.state.degraded) {
          // Retrying now would just read the same outage; the next frame or
          // reconnect tries again.
          setStatus("degraded");
        } else if (incomplete) {
          setStatus("stale");
          if (attempts < MAX_IMMEDIATE_RETRIES) reloadAgainRef.current = true;
        } else {
          setStatus("live");
        }
      } while (reloadAgainRef.current);
    } catch {
      needsReconcileRef.current = true;
      setStatus(stateRef.current.loaded ? "stale" : "error");
    } finally {
      loadingRef.current = false;
    }
  }, [commit]);

  const ingest = useCallback((event: CampusEvent) => {
    if (!stateRef.current.loaded || loadingRef.current) {
      // Snapshot in flight: keep it for the handoff (bounded; overflow forces a refetch).
      const next = [...bufferRef.current, event];
      if (next.length > BUFFER_LIMIT) overflowRef.current = true;
      bufferRef.current = next.slice(-BUFFER_LIMIT);
      return;
    }
    const result = applyEvent(stateRef.current, event, pageVisible());
    if (result.ignored) return;
    commit(result.state, result.moves);
    if (result.gap) {
      needsReconcileRef.current = true;
      if (!stateRef.current.degraded) setStatus("stale");
    }
    if (needsReconcileRef.current) void reload();
  }, [commit, reload]);

  useEffect(() => {
    const offFrame = onAppEvent("app:campus-changed", (detail) => {
      const event = parseCampusEvent(detail);
      if (event) ingest(event);
    });
    // A new stream connection may have missed frames; a bot turning
    // private/inactive (or back) changes who appears. Reconcile once.
    const onReconcile = () => { void reload(); };
    const offReconcileResync = onAppEvent("app:resync", onReconcile);
    const offReconcileBotProfileChanged = onAppEvent("app:bot-profile-changed", onReconcile);
    return () => {
      offFrame();
      offReconcileResync();
      offReconcileBotProfileChanged();
    };
  }, [ingest, reload]);

  // Listen first (above), then read: frames during the load are buffered.
  useEffect(() => {
    let live = true;
    void Promise.resolve().then(() => { if (live) void reload(); });
    return () => { live = false; };
  }, [source, reload]);

  // Turn start/end edges since the baseline.
  useEffect(() => {
    let next = stateRef.current;
    const fetching = loadingRef.current;
    if (!next.loaded && !fetching) return;
    const baseline = turnBaselineRef.current;
    if (fetching) {
      // Stamp each edge with the newest frame seen so far, applied or buffered.
      let afterSeq = next.seq;
      for (const e of bufferRef.current) afterSeq = Math.max(afterSeq ?? e.seq, e.seq);
      for (const id of streaming) if (!baseline.has(id)) edgeBufferRef.current.push({ bot_id: id, busy: true, afterSeq });
      for (const id of baseline) if (!streaming.has(id)) edgeBufferRef.current.push({ bot_id: id, busy: false, afterSeq });
    }
    if (!next.loaded) {
      turnBaselineRef.current = new Set(streaming);
      return;
    }
    const moves: CampusMove[] = [];
    const animate = pageVisible();
    const edge = (id: string, busy: boolean) => {
      const result = setTurnActive(next, id, busy, animate);
      if (result.ignored) return;
      next = result.state;
      moves.push(...result.moves);
    };
    for (const id of streaming) if (!baseline.has(id)) edge(id, true);
    for (const id of baseline) if (!streaming.has(id)) edge(id, false);
    turnBaselineRef.current = new Set(streaming);
    if (next !== stateRef.current) commit(next, moves);
  }, [streaming, commit]);

  const onMoves = useCallback((listener: (moves: CampusMove[]) => void) => {
    listenersRef.current.add(listener);
    return () => { listenersRef.current.delete(listener); };
  }, []);

  const retry = useCallback(() => {
    setStatus("loading");
    void reload();
  }, [reload]);

  return { state, status, retry, onMoves, inject: ingest };
}
