/**
 * Campus geometry (TASK-2119): which buildings exist and where they stand.
 *
 * World units sit on a 2:1 dimetric ground plane; `project` maps them to
 * screen pixels. Buildings come only from data: the Claude-code mansion, any
 * other runtime a bot routes to, every configured house (empty and down ones
 * too) plus any house a bot names, and the café when chat bots exist. Nothing
 * here knows a bot or house by name.
 */
import { CAFE, MANSION_RUNTIME, PLAYGROUND, housePlace, runtimePlace, type CampusHouse, type HouseState, type PlaceId } from "./campusModel";

export const UNIT = 26;

export interface ScreenPoint { x: number; y: number }

/** World (x, y on the ground, z up) → screen pixels, origin at world 0,0,0. */
export function project(x: number, y: number, z = 0): ScreenPoint {
  return { x: (x - y) * UNIT, y: ((x + y) * UNIT) / 2 - z * UNIT };
}

export type BuildingKind = "mansion" | "lodge" | "house" | "cafe" | "playground";

export interface Building {
  id: PlaceId;
  kind: BuildingKind;
  label: string;
  /** Short secondary line: harness, state. */
  detail: string;
  state: HouseState | "up";
  configured: boolean;
  /** Footprint origin and size in world units, wall height. */
  x: number;
  y: number;
  w: number;
  d: number;
  h: number;
  /** Ground point avatars gather around (front lawn). */
  lawn: ScreenPoint;
  /** Avatars per row on the lawn. */
  perRow: number;
  /** The door: where travel paths start and end. */
  door: ScreenPoint;
  /**
   * World distance from the +y face to the first row of standing bots. A lot
   * (the playground) uses a negative gap so bots stand inside it.
   */
  lawnGap: number;
  /** World extent of the lawn in front of the +y face, and its half width. */
  lawnDepth: number;
  lawnHalfWidth: number;
}

export interface CampusLayout {
  buildings: Building[];
  byId: Record<PlaceId, Building>;
  paths: GroundPath[];
  /** The Task Board: a cork board on posts beside the Mansion's lawn. */
  board: BoardPlacement | null;
  /** Screen-space bounds of everything drawn, with a margin. */
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
}

/** World footprint of the Task Board; its face looks down the +y axis. */
export interface BoardPlacement { x: number; y: number }
export const BOARD = { w: 3, bottom: 0.75, top: 2.35 } as const;

/** Beside the Mansion's front lawn, clear of the bots standing on it. */
export function placeBoard(mansion: Building | undefined): BoardPlacement | null {
  if (!mansion) return null;
  return { x: mansion.x + mansion.w / 2 + mansion.lawnHalfWidth + 0.9, y: mansion.y + mansion.d - 1.4 };
}

export function boardCorners(board: BoardPlacement): ScreenPoint[] {
  return [project(board.x, board.y, BOARD.top + 0.6), project(board.x + BOARD.w, board.y, BOARD.top + 0.6),
    project(board.x, board.y + 0.3, 0), project(board.x + BOARD.w, board.y + 0.3, 0)];
}

export interface GroundPath {
  id: string;
  points: ScreenPoint[];
  d: string;
}

export interface LayoutInput {
  /** Runtimes bots are drawn at or route to (excluding "house"/"app"). */
  runtimes: string[];
  houses: CampusHouse[];
  /** House ids a bot names that the pool doesn't list. */
  strayHouses: string[];
  hasCafe: boolean;
  /** Draw the Playground lot (where bots wait with something for the user). */
  hasPlayground?: boolean;
  /** Bots per place, to size lawns. */
  counts: Record<PlaceId, number>;
}

const HOUSE_SPACING = 7;
/** World units between a building's front face and its first lawn row. */
const LAWN_GAP = 1.7;
const HOUSES_PER_ROW = 4;

function lawnRows(count: number, perRow: number): number {
  return Math.max(1, Math.ceil(count / perRow));
}

type BuildingSpec = Omit<Building, "lawn" | "door" | "lawnGap" | "lawnDepth" | "lawnHalfWidth"> & { lawnGap?: number };

function makeBuilding(partial: BuildingSpec, count: number): Building {
  const { x, y, w, d, perRow } = partial;
  const lawnGap = partial.lawnGap ?? LAWN_GAP;
  // Door on the front-left face (the +y face), toward its right end.
  const door = project(x + w * 0.62, y + d, 0);
  const lawn = project(x + w / 2, y + d + lawnGap, 0);
  const lawnDepth = lawnGap + (lawnRows(count, perRow) - 1) * SLOT_STEP_Y + 1;
  const lawnHalfWidth = Math.max(w / 2, ((Math.min(Math.max(count, 1), perRow) - 1) * SLOT_STEP_X) / 2 + 1.2);
  return { ...partial, lawnGap, door, lawn, lawnDepth, lawnHalfWidth };
}

/**
 * The playground lot: left of the street, in front of the café (TASK-2190),
 * equipment at the back, bots in front. Its y is placed in layoutCampus.
 */
const PLAYGROUND_LOT = { x: -11, w: 6, d: 5, h: 0.35, perRow: 3, lawnGap: -2.2 };
/** Café footprint; the playground lines up under it. */
const CAFE_LOT = { x: -10, w: 4, d: 3, h: 1.6, perRow: 3 };
/** Head room between a lawn's last row and the next building's back edge. */
const HEAD_ROOM = 3;

function compareIds(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true });
}

/** Lay out every building the data asks for. */
export function layoutCampus(input: LayoutInput, portrait = false): CampusLayout {
  const buildings: Building[] = [];
  const mansionCount = input.counts[runtimePlace(MANSION_RUNTIME)] ?? 0;
  const mansionPerRow = 5;
  const mansionRows = lawnRows(mansionCount, mansionPerRow);

  buildings.push(makeBuilding({
    id: runtimePlace(MANSION_RUNTIME), kind: "mansion", label: "The Mansion", detail: "claude-code-bridge",
    state: "up", configured: true, x: 0, y: 0, w: 10, d: 7, h: 4.2, perRow: mansionPerRow,
  }, mansionCount));

  // Other runtimes: lodges stacked up the left side of the mansion, each
  // pushed back far enough to clear the previous lodge's lawn.
  const lodges = input.runtimes.filter((r) => r !== MANSION_RUNTIME).sort(compareIds);
  let lodgeY = -1;
  for (const runtime of lodges) {
    const count = input.counts[runtimePlace(runtime)] ?? 0;
    buildings.push(makeBuilding({
      id: runtimePlace(runtime), kind: "lodge", label: lodgeLabel(runtime), detail: runtime,
      state: "up", configured: true, x: -9, y: lodgeY, w: 5, d: 4, h: 2.8, perRow: 3,
    }, count));
    lodgeY += 7 + (lawnRows(count, 3) - 1) * SLOT_STEP_Y;
  }

  // Houses: a street in front of the mansion, wrapping every few houses.
  // The street starts past the mansion's last lawn row, plus head room for
  // the avatars standing there (they extend up the screen from their feet).
  let streetY = 7 + LAWN_GAP + mansionRows * SLOT_STEP_Y + HEAD_ROOM;
  const houseIds = [...input.houses.map((h) => h.id), ...input.strayHouses.filter((id) => !input.houses.some((h) => h.id === id))]
    .sort(compareIds);
  const houseById = new Map(input.houses.map((h) => [h.id, h]));
  for (let start = 0; start < houseIds.length; start += HOUSES_PER_ROW) {
    const rowIds = houseIds.slice(start, start + HOUSES_PER_ROW);
    let deepest = 1;
    rowIds.forEach((id, col) => {
      const house = houseById.get(id);
      const tenants = input.counts[housePlace(id)] ?? 0;
      deepest = Math.max(deepest, lawnRows(tenants, 2));
      buildings.push(makeBuilding({
        id: housePlace(id), kind: "house", label: id.toUpperCase(),
        detail: house ? [house.harness, house.state].filter(Boolean).join(" · ") : "not in pool",
        state: house?.state ?? "unknown", configured: house?.configured ?? false,
        x: 2 + col * HOUSE_SPACING, y: streetY, w: 4, d: 4, h: 2.4, perRow: 2,
      }, tenants));
    });
    streetY += HOUSE_SPACING + (deepest - 1) * SLOT_STEP_Y;
  }

  // The café, then the playground in front of it, down the left of the
  // street, each clearing the lawn above it.
  let leftY = Math.max(lodgeY, 9);
  if (input.hasCafe) {
    const count = input.counts[CAFE] ?? 0;
    buildings.push(makeBuilding({
      id: CAFE, kind: "cafe", label: "Café", detail: "chat bots",
      state: "up", configured: true, ...CAFE_LOT, y: leftY,
    }, count));
    leftY += CAFE_LOT.d + LAWN_GAP + (lawnRows(count, CAFE_LOT.perRow) - 1) * SLOT_STEP_Y + HEAD_ROOM;
  }
  if (input.hasPlayground) {
    buildings.push(makeBuilding({
      id: PLAYGROUND, kind: "playground", label: "Playground", detail: "things bots left for you",
      state: "up", configured: true, ...PLAYGROUND_LOT, y: leftY,
    }, input.counts[PLAYGROUND] ?? 0));
  }

  const arranged = portrait ? portraitBuildings(buildings, input.counts) : buildings;
  const byId: Record<PlaceId, Building> = {};
  for (const b of arranged) byId[b.id] = b;
  const paths = groundPaths(arranged, portrait);
  const bounds = boundsOf(arranged, input.counts, portrait ? 24 : 56);
  const board = placeBoard(arranged.find((b) => b.kind === "mansion"));
  if (board) {
    const pad = portrait ? 24 : 56;
    for (const p of boardCorners(board)) {
      bounds.minX = Math.min(bounds.minX, p.x - pad);
      bounds.minY = Math.min(bounds.minY, p.y - pad);
      bounds.maxX = Math.max(bounds.maxX, p.x + pad);
      bounds.maxY = Math.max(bounds.maxY, p.y + pad);
    }
  }
  if (portrait) {
    for (const p of [...arranged.flatMap(groundCorners), ...paths.flatMap((path) => path.points)]) {
      bounds.minX = Math.min(bounds.minX, p.x - 24);
      bounds.minY = Math.min(bounds.minY, p.y - 24);
      bounds.maxX = Math.max(bounds.maxX, p.x + 24);
      bounds.maxY = Math.max(bounds.maxY, p.y + 24);
    }
  }
  return { buildings: arranged, byId, paths, board, bounds };
}

/** The actual lawn pad, shared by the artwork and visible street routing. */
export function groundCorners(b: Building): ScreenPoint[] {
  const pad = b.kind === "playground" ? 0.4 : 0.7;
  const left = Math.min(b.x - pad, b.x + b.w / 2 - b.lawnHalfWidth);
  const right = Math.max(b.x + b.w + pad, b.x + b.w / 2 + b.lawnHalfWidth);
  const front = b.y + b.d + Math.max(0, b.lawnDepth);
  return [
    project(left, b.y - pad), project(right, b.y - pad),
    project(right, front), project(left, front),
  ];
}

function groundPaths(buildings: Building[], portrait: boolean): GroundPath[] {
  const mansion = buildings.find((b) => b.kind === "mansion");
  if (!mansion) return [];
  const path = (id: string, points: ScreenPoint[]): GroundPath => ({
    id, points, d: points.map((p, i) => `${i === 0 ? "M" : "L"}${p.x},${p.y}`).join(" "),
  });
  if (!portrait) {
    const start = { x: mansion.x + mansion.w * 0.62, y: mansion.y + mansion.d };
    return buildings.filter((b) => b !== mansion).map((b) => {
      const end = { x: b.x + b.w * 0.62, y: b.y + b.d };
      return path(b.id, [
        project(start.x, start.y), project(start.x, start.y + 1.2),
        project(start.x, end.y + 1.2), project(end.x, end.y + 1.2), project(end.x, end.y),
      ]);
    });
  }

  // A dimetric road around the mansion's grounds, not the map boundary.
  // The amenity lane and the houses' shared rear lane join this central loop.
  const centre = mansion.x + mansion.w / 2;
  const left = Math.min(mansion.x - 0.7, centre - mansion.lawnHalfWidth) - 1.2;
  const right = Math.max(mansion.x + mansion.w + 0.7, centre + mansion.lawnHalfWidth) + 1.2;
  const back = mansion.y - 1.9;
  const front = mansion.y + mansion.d + Math.max(0, mansion.lawnDepth) + 1.2;
  const loop = [
    project(left, back), project(right, back), project(right, front),
    project(left, front), project(left, back),
  ];
  const paths = [path("mansion-road", loop)];
  const nearestOnLoop = (p: ScreenPoint): ScreenPoint => {
    const candidates = loop.slice(1).map((b, i) => {
      const a = loop[i], dx = b.x - a.x, dy = b.y - a.y;
      const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)));
      return { x: a.x + dx * t, y: a.y + dy * t };
    });
    return candidates.reduce((a, b) => Math.hypot(a.x - p.x, a.y - p.y) < Math.hypot(b.x - p.x, b.y - p.y) ? a : b);
  };
  const rows = [
    buildings.filter((b) => b.kind === "cafe" || b.kind === "playground"),
    buildings.filter((b) => b.kind === "house"),
  ].filter((row) => row.length > 0);
  for (const row of rows) {
    const rear = row[0].kind === "house";
    const y = rear
      ? Math.min(...row.map((b) => project(b.x, b.y).y)) - 28
      : Math.max(...row.flatMap(groundCorners).map((p) => p.y)) + 28;
    const exits = row.map((b) => project(
      b.x + b.w * 0.62, rear ? b.y - 1.2 : b.y + b.d + Math.max(0, b.lawnDepth) + 0.7,
    ));
    const start = { x: Math.min(...exits.map((p) => p.x)), y };
    const end = { x: Math.max(...exits.map((p) => p.x)), y };
    const junction = { x: (start.x + end.x) / 2, y };
    paths.push(path(`street:${row[0].id}`, [start, end]));
    paths.push(path(`link:${row[0].id}`, [junction, nearestOnLoop(junction)]));
    row.forEach((b, i) => paths.push(path(b.id, [
      rear ? project(b.x + b.w * 0.62, b.y) : b.door, exits[i], { x: exits[i].x, y },
    ])));
  }
  for (const b of buildings.filter((b) => b.kind === "mansion" || b.kind === "lodge")) {
    const rear = project(b.x + b.w * 0.62, b.y);
    paths.push(path(b.id, [rear, nearestOnLoop(rear)]));
  }
  return paths;
}

function lodgeLabel(runtime: string): string {
  const name = runtime.replace(/-bridge$/, "");
  return `${name.charAt(0).toUpperCase()}${name.slice(1)} Lodge`;
}

/** Reflow the same illustrated places, lawns and paths, not a crop of the map. */
function portraitBuildings(buildings: Building[], counts: Record<PlaceId, number>): Building[] {
  // Amenities share the top edge; houses stay one continuous horizontal street.
  // Adding a house grows that street, never starts a staggered row.
  const rows = [
    buildings.filter((b) => b.kind === "cafe" || b.kind === "playground"),
    ...buildings.filter((b) => b.kind === "mansion" || b.kind === "lodge").map((b) => [b]),
    buildings.filter((b) => b.kind === "house"),
  ].filter((row) => row.length > 0);
  const rowGap = (row: Building[]) => row[0].kind === "cafe" || row[0].kind === "playground" ? 80 : 16;
  const boxes = new Map(buildings.map((b) => [b.id, boundsOf([b], counts, 0)]));
  const rowWidth = (row: Building[]) => row.reduce((w, b) => {
    const box = boxes.get(b.id)!;
    return w + box.maxX - box.minX;
  }, rowGap(row) * (row.length - 1));
  const width = Math.max(...rows.map(rowWidth));
  const out = new Map<PlaceId, Building>();
  let top = 0;
  for (const row of rows) {
    let left = (width - rowWidth(row)) / 2;
    const groundY = (b: Building) => project(b.x + b.w, b.y + b.d).y;
    const above = Math.max(...row.map((b) => groundY(b) - boxes.get(b.id)!.minY));
    const below = Math.max(...row.map((b) => boxes.get(b.id)!.maxY - groundY(b)));
    for (const b of row) {
      const box = boxes.get(b.id)!;
      const dx = left - box.minX, dy = top + above - groundY(b);
      // Inverse dimetric projection: move every part of the building together.
      out.set(b.id, {
        ...b, x: b.x + dx / (2 * UNIT) + dy / UNIT, y: b.y + dy / UNIT - dx / (2 * UNIT),
        lawn: { x: b.lawn.x + dx, y: b.lawn.y + dy },
        door: { x: b.door.x + dx, y: b.door.y + dy },
      });
      left += box.maxX - box.minX + rowGap(row);
    }
    // Keep a short connecting lane rather than a long empty approach.
    // The existing bounds already include headroom above the mansion roof.
    top += above + below + (row[0].kind === "cafe" || row[0].kind === "playground" ? 144 : 28);
  }
  return buildings.map((b) => out.get(b.id)!);
}

function boundsOf(buildings: Building[], counts: Record<PlaceId, number>, pad = 56) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const b of buildings) {
    const pts = [project(b.x, b.y, b.h + 3), project(b.x + b.w, b.y, 0), project(b.x, b.y + b.d, 0), project(b.x + b.w, b.y + b.d, 0)];
    const n = counts[b.id] ?? 0;
    for (let i = 0; i < n; i++) {
      const p = slotPoint(b, i, n);
      pts.push({ x: p.x - SLOT_W / 2, y: p.y + 24 }, { x: p.x + SLOT_W / 2, y: p.y - SLOT_H });
    }
    for (const p of pts) {
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    }
  }
  return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
}

/** Avatar slot size on a lawn (card plus name), for bounds. */
export const SLOT_W = 64;
export const SLOT_H = 70;
/** Lawn slot spacing on the ground plane, in world units. */
export const SLOT_STEP_X = 2.6;
export const SLOT_STEP_Y = 2.6;

/**
 * Screen point (feet) of the i-th of n avatars on a building's lawn. Slots
 * sit on the ground plane: a row runs along the front face, and further rows
 * step away from the building, so a lawn never spills sideways into a street.
 */
export function slotPoint(b: Building, i: number, n: number): ScreenPoint {
  const per = Math.max(1, b.perRow);
  const row = Math.floor(i / per);
  const inRow = Math.min(per, n - row * per);
  const col = i % per;
  return project(
    b.x + b.w / 2 + (col - (inRow - 1) / 2) * SLOT_STEP_X,
    b.y + b.d + b.lawnGap + row * SLOT_STEP_Y,
    0,
  );
}