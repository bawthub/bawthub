import {
  derivePalette,
  getPalette,
  type BotColorMap,
  type BotColorPalette,
} from "./botColors";

export type MessageAuthorEntityType = "user" | "bot" | "system";
export type MessageAuthorStatus = "canonical" | "legacy" | "unknown";

/**
 * Canonical conversational identity, independent from protocol role.
 *
 * `presentationResolved` is frontend-only. It lets a hydrated history/live
 * envelope replace the minimal optimistic fallback without changing message
 * identity or creating a second bubble.
 */
export interface MessageAuthor {
  entityType: MessageAuthorEntityType | null;
  entityId: string | null;
  status: MessageAuthorStatus;
  displayName: string;
  color: string;
  avatar: string | null;
  avatarRender: string | null;
  presentationResolved: boolean;
}

const UNKNOWN_AUTHOR: MessageAuthor = {
  entityType: null,
  entityId: null,
  status: "unknown",
  displayName: "Unknown participant",
  color: "slate",
  avatar: null,
  avatarRender: null,
  presentationResolved: false,
};

function normalizeEntityId(value: string): string {
  return value.trim().toLowerCase();
}

function fallbackDisplayName(entityType: MessageAuthorEntityType, entityId: string): string {
  if (!entityId) return "Unknown participant";
  const label = entityId.replace(/[-_]+/g, " ").trim();
  if (!label) return `Unknown ${entityType}`;
  return label.replace(/\b\w/g, (char) => char.toUpperCase());
}

export function unknownMessageAuthor(): MessageAuthor {
  return { ...UNKNOWN_AUTHOR };
}

export function canonicalMessageAuthor(
  entityType: MessageAuthorEntityType,
  entityId: string,
): MessageAuthor {
  const normalizedId = normalizeEntityId(entityId);
  if (!normalizedId) return unknownMessageAuthor();
  return {
    entityType,
    entityId: normalizedId,
    status: "canonical",
    displayName: fallbackDisplayName(entityType, normalizedId),
    color: entityType === "user" ? "sky" : "slate",
    avatar: null,
    avatarRender: null,
    presentationResolved: false,
  };
}

/** Lines the app itself wrote in a reply's place (TASK-4791), for rows made
 *  here. The server's own envelope replaces it once the row is saved. */
export const BAWTHUB_AUTHOR: MessageAuthor = {
  ...canonicalMessageAuthor("system", "bawthub"), displayName: "BawtHub",
};

export function isBawthubLine(author: MessageAuthor | null | undefined): boolean {
  return author?.entityType === "system" && author.entityId === BAWTHUB_AUTHOR.entityId;
}

interface BotAuthorPresentation {
  slug?: string | null;
  name?: string | null;
  color?: string | null;
  display_color?: string | null;
  avatar?: string | null;
  avatar_render?: string | null;
}

export function messageAuthorFromBotProfile(
  botId: string,
  profile: BotAuthorPresentation | null | undefined,
): MessageAuthor {
  if (!profile) return canonicalMessageAuthor("bot", botId);
  return normalizeMessageAuthor({
    entity_type: "bot",
    entity_id: profile.slug || botId,
    status: "canonical",
    display_name: profile.name,
    // TASK-2732: a colorless bot's live bubble uses the same stable color its
    // persisted message envelope will carry, not slate.
    color: profile.color || profile.display_color || "slate",
    avatar: profile.avatar,
    avatar_render: profile.avatar_render,
  });
}

/** Normalize the backend's snake_case envelope into the frontend contract. */
export function normalizeMessageAuthor(raw: unknown): MessageAuthor {
  if (!raw || typeof raw !== "object") return unknownMessageAuthor();
  const record = raw as Record<string, unknown>;
  const rawType = record.entity_type ?? record.entityType;
  const normalizedType = typeof rawType === "string" ? rawType.trim().toLowerCase() : "";
  const entityType: MessageAuthorEntityType | null =
    normalizedType === "user" || normalizedType === "bot" || normalizedType === "system"
      ? normalizedType : null;
  const rawId = record.entity_id ?? record.entityId;
  const entityId = typeof rawId === "string" && rawId.trim()
    ? normalizeEntityId(rawId)
    : null;
  const rawStatus = record.status;
  const status: MessageAuthorStatus =
    rawStatus === "canonical" || rawStatus === "legacy" || rawStatus === "unknown"
      ? rawStatus
      : entityType && entityId
        ? "canonical"
        : "unknown";
  const rawDisplayName = record.display_name ?? record.displayName;
  const displayName = typeof rawDisplayName === "string" && rawDisplayName.trim()
    ? rawDisplayName.trim()
    : entityType && entityId
      ? fallbackDisplayName(entityType, entityId)
      : "Unknown participant";
  const color = typeof record.color === "string" && record.color.trim()
    ? record.color.trim()
    : "slate";
  const avatar = typeof record.avatar === "string" && record.avatar.trim()
    ? record.avatar.trim()
    : null;
  const rawAvatarRender = record.avatar_render ?? record.avatarRender;
  const avatarRender = typeof rawAvatarRender === "string" && rawAvatarRender.trim()
    ? rawAvatarRender.trim()
    : null;

  return {
    entityType,
    entityId,
    status: entityType && entityId ? status : "unknown",
    displayName,
    color,
    avatar,
    avatarRender,
    presentationResolved:
      "display_name" in record ||
      "displayName" in record ||
      "color" in record ||
      "avatar" in record ||
      "avatar_render" in record ||
      "avatarRender" in record,
  };
}

export function isMessageAuthorSelf(
  author: MessageAuthor | null | undefined,
  viewerEntityId: string | null | undefined,
): boolean {
  if (
    author?.entityType !== "user" ||
    author.status === "unknown" ||
    !author.entityId ||
    !viewerEntityId
  ) return false;
  return author.entityId === normalizeEntityId(viewerEntityId);
}

/** A user-role prompt from another bot is outgoing in the recipient's pane,
 * but is not owned by the viewer (delete/link/queue controls stay self-only). */
export function isMessageAuthorOutgoing(
  author: MessageAuthor | null | undefined,
  viewerEntityId: string | null | undefined,
  selectedBotId: string | null | undefined,
): boolean {
  if (isMessageAuthorSelf(author, viewerEntityId)) return true;
  return author?.entityType === "bot" && author.status !== "unknown" &&
    !!author.entityId && !!selectedBotId &&
    author.entityId !== normalizeEntityId(selectedBotId);
}

/** Prefer a resolved presentation without ever changing a known identity. */
export function mergeMessageAuthor(
  current: MessageAuthor | null | undefined,
  incoming: MessageAuthor | null | undefined,
): MessageAuthor | undefined {
  if (!current) return incoming ?? undefined;
  if (!incoming) return current;

  const currentKey = current.entityType && current.entityId
    ? `${current.entityType}:${current.entityId}`
    : null;
  const incomingKey = incoming.entityType && incoming.entityId
    ? `${incoming.entityType}:${incoming.entityId}`
    : null;

  // A fallback for the selected bot may enrich that same bot's minimal live
  // envelope, but it must never repaint another participant as the selection.
  if (currentKey && incomingKey && currentKey !== incomingKey) return current;

  // Absence is represented by `undefined` above. An explicit unknown may gain
  // better unknown/deleted presentation, but it must never become canonical
  // through a selected-bot fallback (or, for users, accidentally become self).
  if (current.status === "unknown") {
    if (incoming.status !== "unknown") return current;
    if (currentKey && incomingKey && currentKey !== incomingKey) return current;
    if (incoming.presentationResolved && !current.presentationResolved) return incoming;
    return current;
  }

  if (current.presentationResolved && !incoming.presentationResolved) return current;
  if (incoming.presentationResolved && !current.presentationResolved) return incoming;
  return current;
}

/** Merge for the message store, which only receives server data and
 * optimistic rows. TASK-3229: a row first cached with no identity at all
 * (an early history/stand-in copy) takes the sender from a later resolved
 * server envelope, such as turn_start. Without this the bubble stayed
 * "Unknown participant" until a reload, since nothing refetches history.
 * Display-time fallbacks still go through mergeMessageAuthor, so a selected
 * bot can never repaint an unknown row.
 * TASK-4791: a running reply is shown as the bot's until the server says the
 * app wrote it, or the other way round for a failure note made here. */
export function mergeStoredMessageAuthor(
  current: MessageAuthor | null | undefined,
  incoming: MessageAuthor | null | undefined,
): MessageAuthor | undefined {
  if (
    current?.status === "unknown" && !current.entityType && !current.entityId &&
    incoming?.presentationResolved && incoming.status !== "unknown" &&
    incoming.entityType && incoming.entityId
  ) return incoming;
  if (incoming?.presentationResolved && (
    (current?.entityType === "bot" && incoming.entityType === "system") ||
    (current?.entityType === "system" && !current.presentationResolved && incoming.entityType === "bot")
  )) return incoming;
  return mergeMessageAuthor(current, incoming);
}

/** Apply a fresh backend/profile presentation to the same known identity.
 * Unlike mergeMessageAuthor, this is explicitly authoritative and may replace
 * an already-resolved color/avatar/name after the profile changes. */
export function refreshMessageAuthorPresentation(
  current: MessageAuthor | null | undefined,
  incoming: MessageAuthor | null | undefined,
): MessageAuthor | undefined {
  if (!incoming?.presentationResolved) return current ?? incoming ?? undefined;
  if (!current) return incoming;
  const currentKey = current.entityType && current.entityId
    ? `${current.entityType}:${current.entityId}`
    : null;
  const incomingKey = incoming.entityType && incoming.entityId
    ? `${incoming.entityType}:${incoming.entityId}`
    : null;
  if (!currentKey || currentKey !== incomingKey) return current;
  // TASK-3013: an unchanged presentation keeps the current object, so a quiet
  // history resync doesn't replace every row and redraw the transcript.
  if (
    current.presentationResolved &&
    current.status === incoming.status &&
    current.displayName === incoming.displayName &&
    current.color === incoming.color &&
    current.avatar === incoming.avatar &&
    current.avatarRender === incoming.avatarRender
  ) return current;
  return incoming;
}

/**
 * Pick an already-resolved presentation for an identity we are about to render
 * optimistically, falling back to the minimal canonical author when the resolved
 * one is missing, unresolved, or belongs to somebody else.
 *
 * This is what keeps an optimistic bubble from painting a generic fallback color
 * on its first frame and then repainting when the server envelope lands. The
 * identity guard matters because the resolved presentation comes from a cache
 * that can still hold the previous user/bot for a frame after a switch — a wrong
 * color for one frame is a bug, but a wrong *identity* is a much worse one.
 */
export function resolvedAuthorOr(
  entityType: MessageAuthorEntityType,
  entityId: string,
  resolved: MessageAuthor | null | undefined,
): MessageAuthor {
  const fallback = canonicalMessageAuthor(entityType, entityId);
  if (!resolved?.presentationResolved) return fallback;
  if (resolved.entityType !== entityType) return fallback;
  if (!fallback.entityId || resolved.entityId !== fallback.entityId) return fallback;
  return resolved;
}

export interface ChatAuthorPresentationState {
  colorMap: BotColorMap;
  paletteReady: boolean;
  viewerAuthor: MessageAuthor | null;
  viewerId: string;
  viewerPending: boolean;
  botPending: boolean;
  paletteFailed?: boolean;
  viewerFailed?: boolean;
  botFailed?: boolean;
}

/** Hold the row during initial resolution. On lookup failure, keep the
 * message readable without inventing a bubble or avatar color. */
export function chatAuthorPresentation(
  current: MessageAuthor | null | undefined,
  botFallback: MessageAuthor | undefined,
  state: ChatAuthorPresentationState,
): { author: MessageAuthor; palette: BotColorPalette | null } | null {
  const candidate = current ?? botFallback ?? unknownMessageAuthor();
  const isViewer = isMessageAuthorSelf(candidate, state.viewerId);
  const fallback = isViewer ? state.viewerAuthor : botFallback;
  const author = mergeMessageAuthor(candidate, fallback) ?? candidate;
  const unresolved = !author.presentationResolved && author.status !== "unknown";
  const isSelectedBot = author.entityType === "bot" && author.entityId === botFallback?.entityId;
  const needsCatalog = !state.paletteReady && !/^#[0-9a-f]{6}$/i.test(author.color.trim());
  if ((needsCatalog && state.paletteFailed) ||
      (unresolved && ((isViewer && state.viewerFailed) || (isSelectedBot && state.botFailed)))) {
    return { author, palette: null };
  }
  // Even builtin names can be overridden by the tenant catalog. Raw hex
  // colors are complete on their own and don't have to wait for it.
  if (needsCatalog || (unresolved && ((isViewer && state.viewerPending) || (isSelectedBot && state.botPending)))) return null;
  return { author, palette: messageAuthorPalette(author.presentationResolved ? author : null, state.colorMap) };
}

export function messageAuthorPalette(
  author: MessageAuthor | null | undefined,
  colorMap: BotColorMap,
): BotColorPalette {
  const color = author?.color?.trim();
  if (color && /^#[0-9a-f]{6}$/i.test(color)) return derivePalette(color);
  return getPalette(colorMap, color || "slate");
}
