/**
 * Campus state (TASK-2119): the llm-bawt snapshot `GET /v1/campus` plus its
 * live frames `bot_location_changed` / `house_state_changed` (TASK-2120) and
 * `house_preview_changed` (TASK-2131: what each house's preview serves).
 *
 * Pure and framework-free so the handoff rules are testable:
 * - one `seq` counter orders the snapshot and every event; an event at or
 *   below the applied seq is old (dropped), a jump past +1 means a gap
 *   (applied, then the caller refetches once);
 * - events that arrive while the snapshot loads are buffered and re-applied
 *   on top of it, so nothing between load and subscribe is lost;
 * - only a live, in-order event may animate. Snapshot loads, buffered
 *   replays and reconnect catch-up change state silently.
 */

/** Window event both campus frames are relayed as (chat/stream/windowRelays). */
import { EMPTY_HARNESS, harnessFromSnapshot, parseLatest, parseSlot, slotKey, type HarnessInfo, type HarnessLatest, type HarnessSlot } from "./campusHarness";

export const CAMPUS_WINDOW_EVENT = "app:campus-changed";

/** Where new turns route (llm-bawt TASK-2116 resolver). */
export interface CampusLocation {
  runtime: string;
  house?: string;
  pinned?: boolean;
  /** false: the house has no live lease, turns fall back to `runtime`; null: unreadable. */
  house_live?: boolean | null;
}

/** Where the running turn executes; null idle, "unknown" not recorded. */
export type ActiveLocation = { runtime: string; house?: string } | null | "unknown";

export interface CampusBot {
  bot_id: string;
  assigned: string | null;
  pinned: boolean;
  route: CampusLocation;
  active: ActiveLocation;
  /** Monotonic per-bot location version; null/absent when unknown. */
  version?: number | null;
}

export type HouseState = "up" | "down" | "recreating" | "unknown";

/** What a house's preview serves (llm-bawt agent_bridge.house_preview). */
export interface HousePreview {
  /** false: the preview process runs but its port doesn't answer yet. */
  up: boolean;
  checkout: string;
  repo: string | null;
  branch: string | null;
  commit: string | null;
  task: string | null;
  /** TASK-2390: behind the house's sign-in gate; open it through a one-use link. */
  gated?: boolean;
}

/** null: no preview running; "unknown": couldn't be read. */
export type HousePreviewState = HousePreview | null | "unknown";

export interface CampusHouse {
  id: string;
  /** null when unknown. */
  harness: string | null;
  state: HouseState;
  configured: boolean;
  tenants: string[];
  /** Tenants this viewer may not see (private/inactive bots). */
  hidden_tenants?: number;
  /** The house's preview origin (pool config), e.g. https://dev1.example.com. */
  preview_host: string | null;
  /** Absent from older backends. */
  preview?: HousePreviewState;
}

export interface CampusSnapshot {
  /** null: the sequence store was unreadable; rows are best-effort (degraded). */
  seq: number | null;
  ts: string;
  pool_configured: boolean;
  /** The shared dev site (pool `mansion_origin`); absent from older backends. */
  mansion?: { preview_host: string | null };
  bots: CampusBot[];
  houses: CampusHouse[];
  /** TASK-2470: running vs latest harness versions; absent from older backends. */
  harness?: unknown;
}

export type MoveReason =
  | "move_in" | "move_out" | "new_session" | "idle_evict" | "pinned_change"
  | "house_down_fallback" | "house_up";

export interface BotLocationChanged {
  _type: "bot_location_changed";
  event_id: string;
  seq: number;
  ts: string;
  bot_id: string;
  kind: "assignment" | "route";
  /** null: the profile was created straight into a house. */
  from: CampusLocation | null;
  /** null: a housed bot was deleted. */
  to: CampusLocation | null;
  reason: MoveReason | string;
  /** The bot's location version after this change; a lower one than held is stale. */
  version?: number | null;
}

export interface HouseStateChanged {
  _type: "house_state_changed";
  event_id: string;
  seq: number;
  ts: string;
  house_id: string;
  from: HouseState | null;
  to: HouseState;
  tenants: string[];
  hidden_tenants?: number;
}

export interface HousePreviewChanged {
  _type: "house_preview_changed";
  event_id: string;
  seq: number;
  ts: string;
  house_id: string;
  preview: HousePreview | null;
}

export interface HarnessVersionsChanged extends HarnessSlot {
  _type: "harness_versions_changed";
  event_id: string;
  seq: number;
  ts: string;
}

export interface HarnessLatestChanged {
  _type: "harness_latest_changed";
  event_id: string;
  seq: number;
  ts: string;
  latest: HarnessLatest | null;
}

export type CampusEvent = BotLocationChanged | HouseStateChanged | HousePreviewChanged
  | HarnessVersionsChanged | HarnessLatestChanged;

/** A building, by kind: the Claude-code mansion, another runtime, a house, the café. */
export type PlaceId = string;
export const CAFE: PlaceId = "cafe";
/** The Playground lot (TASK-2190): bots with an unopened artifact for the user wait here. */
export const PLAYGROUND: PlaceId = "playground";
export const UNPLACED: PlaceId = "unplaced";
export const MANSION_RUNTIME = "claude-code-bridge";

export function runtimePlace(runtime: string): PlaceId {
  return `runtime:${runtime}`;
}

export function housePlace(id: string): PlaceId {
  return `house:${id}`;
}

/** The building a location stands for. */
export function placeOf(loc: { runtime: string; house?: string } | null | undefined): PlaceId {
  if (!loc || typeof loc.runtime !== "string" || !loc.runtime) return UNPLACED;
  if (loc.runtime === "house") return loc.house ? housePlace(loc.house) : UNPLACED;
  if (loc.runtime === "app") return CAFE;
  return runtimePlace(loc.runtime);
}

export interface CampusState {
  /** A snapshot has been installed (independent of the sequence watermark). */
  loaded: boolean;
  /** The installed snapshot had no seq: no ordering guarantee until a full one. */
  degraded: boolean;
  /** Applied sequence watermark; null before a snapshot or after a degraded one. */
  seq: number | null;
  poolConfigured: boolean;
  /** The shared dev site the mansion links to; null when not configured. */
  mansionPreviewHost: string | null;
  bots: Record<string, CampusBot>;
  houses: Record<string, CampusHouse>;
  harness: HarnessInfo;
  /** Live turns this client saw start: their route at that moment. */
  liveActive: Record<string, ActiveLocation>;
  /** Recently applied event ids (bounded). */
  seen: string[];
  /** Events kept for re-application over a snapshot that is older than them. */
  recent: CampusEvent[];
}

export const EMPTY_CAMPUS: CampusState = {
  loaded: false, degraded: false, seq: null, poolConfigured: false, mansionPreviewHost: null, bots: {}, houses: {}, harness: EMPTY_HARNESS, liveActive: {}, seen: [], recent: [],
};

const SEEN_LIMIT = 256;
const RECENT_LIMIT = 128;

/** Where a bot is drawn: its running turn's location when known, else its next-turn route. */
export function displayPlace(bot: CampusBot, liveActive?: ActiveLocation): PlaceId {
  const active = liveActive !== undefined ? liveActive : bot.active;
  // Assigned to a live house but this turn still runs elsewhere: draw it at
  // the house ("moving in") so the house's label and occupants agree (TASK-2181).
  if (movingInto(bot, active)) return placeOf(bot.route);
  if (active && active !== "unknown") return placeOf(active);
  return placeOf(bot.route);
}

function movingInto(bot: CampusBot, active: ActiveLocation): boolean {
  const r = bot.route;
  return r.runtime === "house" && !!r.house
    // The backend omits house_live when the house is up; only false (down) and null (unknown) hold the bot back.
    && r.house_live !== false && r.house_live !== null
    && !!active && active !== "unknown" && placeOf(active) !== placeOf(r);
}

export interface BotBadges {
  /** Next turn goes elsewhere (a running turn keeps its place). */
  next: PlaceId | null;
  /** Assigned house is down; turns fall back to the route's runtime. */
  fallbackFrom: string | null;
  /** Location can't be known right now (lease unreadable / turn route unrecorded). */
  unknown: boolean;
  pinned: boolean;
  /** Assigned here; the current turn still runs at its previous place. */
  movingIn: boolean;
}

export function botBadges(bot: CampusBot, liveActive?: ActiveLocation): BotBadges {
  const active = liveActive !== undefined ? liveActive : bot.active;
  const shown = displayPlace(bot, liveActive);
  const route = placeOf(bot.route);
  return {
    next: route !== shown ? route : null,
    fallbackFrom: bot.route.house_live === false && bot.route.house ? bot.route.house : null,
    unknown: active === "unknown" || bot.route.house_live === null,
    pinned: bot.pinned || bot.route.pinned === true,
    movingIn: movingInto(bot, active),
  };
}

/** A visible move the scene may animate. */
export interface CampusMove {
  bot_id: string;
  from: PlaceId;
  to: PlaceId;
  reason: string;
}

export interface ApplyResult {
  state: CampusState;
  /** Moves to animate; empty unless `animate` and the drawn place changed. */
  moves: CampusMove[];
  /** The event skipped ahead of the applied seq: refetch the snapshot once. */
  gap: boolean;
  /** The event was old or a duplicate and changed nothing. */
  ignored: boolean;
}

function remember(state: CampusState, event: CampusEvent): Pick<CampusState, "seen" | "recent"> {
  return {
    seen: [...state.seen, event.event_id].slice(-SEEN_LIMIT),
    recent: [...state.recent, event].slice(-RECENT_LIMIT),
  };
}

function placesFor(state: CampusState): Record<string, PlaceId> {
  const out: Record<string, PlaceId> = {};
  for (const [id, bot] of Object.entries(state.bots)) out[id] = displayPlace(bot, state.liveActive[id]);
  return out;
}

/** Apply one event's state change, ignoring seq bookkeeping. */
function applyChange(state: CampusState, event: CampusEvent): CampusState {
  if (event._type === "harness_versions_changed") {
    const row = parseSlot(event);
    if (!row) return state;
    const slots = { ...(state.harness.slots ?? {}), [slotKey(row.slot, row.backend)]: row };
    return { ...state, harness: { ...state.harness, slots } };
  }
  if (event._type === "harness_latest_changed") {
    return { ...state, harness: { ...state.harness, latest: event.latest } };
  }
  if (event._type === "house_preview_changed") {
    const prev = state.houses[event.house_id];
    const house: CampusHouse = prev
      ? { ...prev, preview: event.preview }
      : { id: event.house_id, harness: null, state: "unknown", configured: false, tenants: [], hidden_tenants: 0, preview_host: null, preview: event.preview };
    return { ...state, houses: { ...state.houses, [event.house_id]: house } };
  }
  if (event._type === "house_state_changed") {
    const prev = state.houses[event.house_id];
    const hidden = event.hidden_tenants ?? prev?.hidden_tenants ?? 0;
    const house: CampusHouse = prev
      ? { ...prev, state: event.to, tenants: event.tenants ?? prev.tenants, hidden_tenants: hidden }
      : { id: event.house_id, harness: null, state: event.to, configured: false, tenants: event.tenants ?? [], hidden_tenants: hidden, preview_host: null };
    return { ...state, houses: { ...state.houses, [event.house_id]: house } };
  }
  const prev = state.bots[event.bot_id];
  // Per-bot version (snapshot or last applied frame). An assignment must be
  // strictly newer; a route frame may share the version of the assignment it
  // reroutes. A stale frame changes nothing, though its seq still counts.
  const held = prev?.version;
  if (typeof held === "number" && typeof event.version === "number") {
    const stale = event.kind === "assignment" ? event.version <= held : event.version < held;
    if (stale) return state;
  }
  const version = typeof event.version === "number" ? Math.max(event.version, held ?? event.version) : held ?? null;
  const to = event.to;
  if (!to) {
    // A housed bot was deleted: drop it and its tenancy.
    const bots = { ...state.bots };
    delete bots[event.bot_id];
    const houses = { ...state.houses };
    for (const [id, house] of Object.entries(houses)) {
      if (house.tenants.includes(event.bot_id)) houses[id] = { ...house, tenants: house.tenants.filter((t) => t !== event.bot_id) };
    }
    return { ...state, bots, houses };
  }
  // Only assignment frames change the assigned house; a route frame (house
  // down fallback, house back up) moves where turns go, not the tenancy.
  const assigned = event.kind === "assignment" || !prev ? to.house ?? null : prev.assigned;
  const bot: CampusBot = {
    bot_id: event.bot_id,
    assigned,
    pinned: to.pinned ?? prev?.pinned ?? false,
    route: to,
    active: prev?.active ?? null,
    version,
  };
  const houses = { ...state.houses };
  // Keep house tenant lists in step with assignment events.
  const oldHouse = prev?.assigned ?? null;
  if (event.kind === "assignment" && oldHouse !== assigned) {
    if (oldHouse && houses[oldHouse]) {
      houses[oldHouse] = { ...houses[oldHouse], tenants: houses[oldHouse].tenants.filter((t) => t !== event.bot_id) };
    }
    if (assigned && houses[assigned] && !houses[assigned].tenants.includes(event.bot_id)) {
      houses[assigned] = { ...houses[assigned], tenants: [...houses[assigned].tenants, event.bot_id] };
    }
  }
  return { ...state, bots: { ...state.bots, [event.bot_id]: bot }, houses };
}

function diffMoves(before: Record<string, PlaceId>, after: Record<string, PlaceId>, reason: string): CampusMove[] {
  const moves: CampusMove[] = [];
  for (const [id, to] of Object.entries(after)) {
    const from = before[id];
    if (from !== undefined && from !== to) moves.push({ bot_id: id, from, to, reason });
  }
  return moves;
}

/**
 * Apply a live frame. `animate` is the caller's word that this is a live
 * arrival (not a buffered or catch-up replay); moves are reported only then,
 * only for in-order events, and never for a pin-only change.
 */
export function applyEvent(state: CampusState, event: CampusEvent, animate: boolean): ApplyResult {
  if (!state.loaded || state.seen.includes(event.event_id)) return { state, moves: [], gap: false, ignored: true };
  if (state.seq === null) {
    // Degraded snapshot: nothing to order against. Take the frame (per-bot
    // versions still guard it), adopt its seq, and ask for a full snapshot.
    const next: CampusState = { ...applyChange(state, event), seq: event.seq, ...remember(state, event) };
    return { state: next, moves: [], gap: true, ignored: false };
  }
  if (event.seq <= state.seq) return { state, moves: [], gap: false, ignored: true };
  const gap = event.seq > state.seq + 1;
  const before = placesFor(state);
  const changed = applyChange(state, event);
  const next: CampusState = { ...changed, seq: event.seq, ...remember(state, event) };
  if (event._type !== "bot_location_changed" && event._type !== "house_state_changed") return { state: next, moves: [], gap, ignored: false };
  const reason = event._type === "bot_location_changed" ? event.reason : `house_${event.to}`;
  const moves = animate && !gap && !(event._type === "bot_location_changed" && event.reason === "pinned_change")
    ? diffMoves(before, placesFor(next), reason)
    : [];
  return { state: next, moves, gap, ignored: false };
}

/**
 * Replace state with a snapshot, then re-apply any newer events already seen
 * (buffered during the load, or applied before a refetch). Never animates and
 * never rolls back past an event newer than the snapshot.
 */
export function applySnapshot(state: CampusState, snap: CampusSnapshot, buffered: CampusEvent[] = []): CampusState {
  return snapshotHandoff(state, snap, buffered).state;
}

export interface HandoffResult {
  state: CampusState;
  /**
   * The installed state is known to be incomplete: the frames re-applied over
   * the snapshot skip a seq, or the snapshot was degraded. Reconcile again.
   */
  gap: boolean;
}

/**
 * A turn start/end observed while a snapshot request was in flight, stamped
 * with the highest frame seq seen at that moment (null: none yet), so the
 * handoff can replay it in order with the buffered frames.
 */
export interface TurnEdge {
  bot_id: string;
  busy: boolean;
  afterSeq: number | null;
}

/**
 * {@link applySnapshot}, also reporting whether the handoff left a hole.
 * `edges` are replayed silently, each before the first frame newer than the
 * edge's `afterSeq`, so a turn that started before a move keeps running where
 * it started.
 */
export function snapshotHandoff(
  state: CampusState, snap: CampusSnapshot, buffered: CampusEvent[] = [], edges: TurnEdge[] = [],
): HandoffResult {
  const bots: Record<string, CampusBot> = {};
  for (const bot of snap.bots ?? []) bots[bot.bot_id] = bot;
  const houses: Record<string, CampusHouse> = {};
  for (const house of snap.houses ?? []) houses[house.id] = house;
  const snapSeq = typeof snap.seq === "number" ? snap.seq : null;
  // The snapshot's `active` already reflects turns running at its read.
  let next: CampusState = {
    loaded: true, degraded: snapSeq === null,
    seq: snapSeq, poolConfigured: !!snap.pool_configured, mansionPreviewHost: snap.mansion?.preview_host ?? null, bots, houses, harness: harnessFromSnapshot(snap.harness),
    liveActive: {}, seen: [], recent: [],
  };
  const pending = [...state.recent, ...buffered]
    .filter((e) => snapSeq === null || e.seq > snapSeq)
    .sort((a, b) => a.seq - b.seq);
  let gap = snapSeq === null;
  let expected = snapSeq === null ? null : snapSeq + 1;
  let edgeAt = 0;
  const replayEdgesBefore = (seq: number) => {
    while (edgeAt < edges.length && (edges[edgeAt].afterSeq ?? -Infinity) < seq) {
      const edge = edges[edgeAt++];
      const r = setTurnActive(next, edge.bot_id, edge.busy, false);
      if (!r.ignored) next = r.state;
    }
  };
  for (const event of pending) {
    if (next.seen.includes(event.event_id)) continue;
    replayEdgesBefore(event.seq);
    if (expected !== null && event.seq > expected) gap = true;
    expected = event.seq + 1;
    next = { ...applyChange(next, event), seq: Math.max(next.seq ?? 0, event.seq), ...remember(next, event) };
  }
  replayEdgesBefore(Infinity);
  return { state: next, gap };
}

/**
 * A turn started or ended for `botId` (the existing turn lifecycle). At start
 * the running turn executes at the bot's current route; at the end the bot is
 * drawn at its route again. Returns the move this causes, if any.
 */
export function setTurnActive(state: CampusState, botId: string, busy: boolean, animate: boolean): ApplyResult {
  const bot = state.bots[botId];
  if (!bot) return { state, moves: [], gap: false, ignored: true };
  const current = state.liveActive[botId];
  const wasBusy = current !== undefined ? current !== null : bot.active !== null;
  if (wasBusy === busy) return { state, moves: [], gap: false, ignored: true };
  const before = displayPlace(bot, current);
  const active: ActiveLocation = busy ? { runtime: bot.route.runtime, ...(bot.route.house && bot.route.runtime === "house" ? { house: bot.route.house } : {}) } : null;
  const next = { ...state, liveActive: { ...state.liveActive, [botId]: active } };
  const after = displayPlace(bot, active);
  const moves = animate && before !== after ? [{ bot_id: botId, from: before, to: after, reason: "next_turn" }] : [];
  return { state: next, moves, gap: false, ignored: false };
}

/** Parse a relayed frame into a campus event, or null. */
export function parseCampusEvent(detail: unknown): CampusEvent | null {
  const d = detail as Partial<CampusEvent> | null;
  if (!d || typeof d !== "object" || typeof d.event_id !== "string" || typeof d.seq !== "number") return null;
  if (d._type === "bot_location_changed") {
    const e = d as Partial<BotLocationChanged>;
    if (typeof e.bot_id !== "string") return null;
    if (e.to !== null && (typeof e.to !== "object" || typeof e.to.runtime !== "string")) return null;
    return e as BotLocationChanged;
  }
  if (d._type === "house_state_changed") {
    const e = d as Partial<HouseStateChanged>;
    if (typeof e.house_id !== "string" || typeof e.to !== "string") return null;
    return { ...e, tenants: Array.isArray(e.tenants) ? e.tenants : [] } as HouseStateChanged;
  }
  if (d._type === "house_preview_changed") {
    const e = d as Partial<HousePreviewChanged>;
    if (typeof e.house_id !== "string") return null;
    const preview = e.preview && typeof e.preview === "object" && typeof e.preview.checkout === "string" ? e.preview : null;
    return { ...e, preview } as HousePreviewChanged;
  }
  if (d._type === "harness_versions_changed") {
    const row = parseSlot(d);
    return row ? { ...(d as HarnessVersionsChanged), ...row } : null;
  }
  if (d._type === "harness_latest_changed") {
    return { ...(d as HarnessLatestChanged), latest: parseLatest((d as Partial<HarnessLatestChanged>).latest) };
  }
  return null;
}

/** Plain-language cue for why a bot moved. */
export function reasonLabel(reason: string): string {
  switch (reason) {
    case "move_in": return "moved in";
    case "move_out": return "moved out";
    case "new_session": return "/new — house vacated";
    case "idle_evict": return "idle cleanup";
    case "house_down_fallback": return "house went down";
    case "house_up": return "house back up";
    case "next_turn": return "next turn";
    case "pinned_change": return "pin changed";
    case "playground_sent": return "left you something";
    case "playground_opened": return "you opened it";
    default: return reason.replace(/_/g, " ");
  }
}

/** Reasons that read as being sent away rather than choosing to go. */
export function isEviction(reason: string): boolean {
  return reason === "new_session" || reason === "idle_evict" || reason === "house_down_fallback";
}
