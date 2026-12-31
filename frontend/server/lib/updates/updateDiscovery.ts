/**
 * Release update discovery for an installed BawtHub (TASK-2532).
 *
 * The server asks the official release feed for new versions at most once a day
 * (browsers never poll), and not at all on its own when the owner turns the
 * automatic check off (TASK-3945). What the feed said is stored in the DB, so
 * restarts, page visits and channel changes reuse it instead of asking again.
 * The newest eligible release for the install's channel is compared with the
 * version baked into this frontend image, and one bell entry per newer version
 * goes in each default recipient's notifications.
 * The dedupe key is the bell's own unique (recipient, turnId), so restarts and
 * repeated checks never add a second entry. Nothing is ever installed from
 * here: Settings → Updates shows the supported update command.
 */
import type { UpdateChannel, UpdateStatus } from "@/lib/wire/settings";
import { prisma } from "../prisma";
import { releaseInfo } from "../releaseInfo";
import { defaultNotificationRecipients } from "../notificationRecipients";
import { publishNotificationRows } from "../notificationEvents";
import { llmFetch } from "../llmFetch";
import {
  RELEASE_FEED_URL, compareUpdate, isUpdateChannel, newestPerChannel, updateNotificationTurnId,
  type FeedRelease, type NewestReleases,
} from "./releaseFeed";

export const UPDATE_SETTINGS_ENTITY = "_global";
export const UPDATE_CHANNEL_KEY = "updates.channel";
export const UPDATE_AUTO_CHECK_KEY = "updates.autoCheck";
export const UPDATE_LAST_CHECK_KEY = "updates.lastCheck";
export const UPDATES_PATH = "/settings/updates";
export const UPDATE_BOT_ID = "updates";

export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** How soon to look again when the DB couldn't be read (no feed request was made). */
const DB_RETRY_MS = 60 * 60 * 1000;
const FIRST_CHECK_DELAY_MS = 30 * 1000;
const FEED_TIMEOUT_MS = 15 * 1000;
const MAX_FEED_BYTES = 2 * 1024 * 1024;

export type UpdateCheck = {
  channel: UpdateChannel;
  installed: string | null;
  status: UpdateStatus;
  latest: FeedRelease | null;
  /** When the feed was last asked; null when it never was. */
  checkedAt: string | null;
  /** The server asks the feed by itself once a day. */
  autoCheck: boolean;
  /**
   * Why the feed was unavailable, in plain words; null otherwise. Not named
   * `error`: the client treats a response `error` field as a failed request.
   */
  feedError: string | null;
};

/** The last feed read, shared by every process on this database. */
export type StoredCheck = {
  /** When the feed was asked. Saved before asking, so a crash or restart can't ask twice. */
  checkedAt: string;
  /** The newest release per channel; null when the feed couldn't be read. */
  newest: NewestReleases | null;
  feedError: string | null;
};

export type DiscoveryDeps = {
  fetch: typeof fetch;
  installedVersion: () => string | null;
  readChannel: () => Promise<UpdateChannel>;
  readAutoCheck: () => Promise<boolean>;
  readStored: () => Promise<StoredCheck | null>;
  writeStored: (check: StoredCheck) => Promise<void>;
  /** Save `next` only if the stored check is still `previous`; false when another process got there first. */
  claim: (previous: StoredCheck | null, next: StoredCheck) => Promise<boolean>;
  recipients: () => Promise<string[]>;
  notify: (entityId: string, release: FeedRelease, channel: UpdateChannel) => Promise<void>;
  /** Tell connected clients (Settings › Updates and the bell) to refetch. */
  announce: () => Promise<void>;
  now: () => Date;
};

const settingWhere = (key: string) => ({ entityId_key: { entityId: UPDATE_SETTINGS_ENTITY, key } });

/** One install-wide setting (Settings › Updates and Away from home). */
export async function readSetting(key: string): Promise<string | null> {
  return (await prisma.userPreference.findUnique({ where: settingWhere(key) }))?.value ?? null;
}

export async function writeSetting(key: string, value: string): Promise<void> {
  await prisma.userPreference.upsert({
    where: settingWhere(key),
    create: { entityId: UPDATE_SETTINGS_ENTITY, key, value },
    update: { value },
  });
}

export async function deleteSetting(key: string): Promise<void> {
  await prisma.userPreference.deleteMany({ where: { entityId: UPDATE_SETTINGS_ENTITY, key } });
}

export async function readUpdateChannel(): Promise<UpdateChannel> {
  const value = await readSetting(UPDATE_CHANNEL_KEY);
  return isUpdateChannel(value) ? value : "stable";
}

export async function writeUpdateChannel(channel: UpdateChannel): Promise<void> {
  await writeSetting(UPDATE_CHANNEL_KEY, channel);
}

/** On unless the owner turned it off. */
export async function readAutoCheck(): Promise<boolean> {
  return (await readSetting(UPDATE_AUTO_CHECK_KEY)) !== "off";
}

export async function writeAutoCheck(on: boolean): Promise<void> {
  await writeSetting(UPDATE_AUTO_CHECK_KEY, on ? "on" : "off");
}

export function parseStoredCheck(value: string | null): StoredCheck | null {
  if (!value) return null;
  try {
    const stored = JSON.parse(value) as StoredCheck | null;
    return stored && Number.isFinite(Date.parse(stored.checkedAt)) ? stored : null;
  } catch {
    return null;
  }
}

async function claimCheck(previous: StoredCheck | null, next: StoredCheck): Promise<boolean> {
  const value = JSON.stringify(next);
  if (previous) {
    const { count } = await prisma.userPreference.updateMany({
      where: { entityId: UPDATE_SETTINGS_ENTITY, key: UPDATE_LAST_CHECK_KEY, value: JSON.stringify(previous) },
      data: { value },
    });
    return count === 1;
  }
  // No usable record: a missing row is created once; an unreadable one is replaced.
  const { count } = await prisma.userPreference.createMany({
    data: [{ entityId: UPDATE_SETTINGS_ENTITY, key: UPDATE_LAST_CHECK_KEY, value }], skipDuplicates: true,
  });
  if (count === 1) return true;
  if (parseStoredCheck(await readSetting(UPDATE_LAST_CHECK_KEY))) return false;
  await writeSetting(UPDATE_LAST_CHECK_KEY, value);
  return true;
}

async function notifyRecipient(entityId: string, release: FeedRelease, channel: UpdateChannel): Promise<void> {
  const turnId = updateNotificationTurnId(release.version);
  await prisma.botReplyNotification.upsert({
    where: { entityId_turnId: { entityId, turnId } },
    create: {
      entityId, turnId, botId: UPDATE_BOT_ID, kind: "other", severity: "INFO",
      title: `BawtHub ${release.version} is available`,
      body: "A newer release is out. Open Settings › Updates for what changed and how to update.",
      metadata: { type: "release_update", version: release.version, channel, link: UPDATES_PATH },
    },
    // A repeat check never touches the entry or its read state.
    update: {},
  });
  await publishNotificationRows(entityId, { turnIds: [turnId] });
}

export const defaultDiscoveryDeps: DiscoveryDeps = {
  fetch: (...args) => fetch(...args),
  installedVersion: () => releaseInfo()?.version ?? null,
  readChannel: readUpdateChannel,
  readAutoCheck,
  readStored: async () => parseStoredCheck(await readSetting(UPDATE_LAST_CHECK_KEY)),
  writeStored: (check) => writeSetting(UPDATE_LAST_CHECK_KEY, JSON.stringify(check)),
  claim: claimCheck,
  recipients: () => defaultNotificationRecipients(),
  notify: notifyRecipient,
  announce: announceToClients,
  now: () => new Date(),
};

/**
 * Mark the `release_updates` and `notifications` topics on the app stream
 * (llm-bawt's state_changed). Best effort: clients also refetch on resync.
 */
export async function announceToClients(): Promise<void> {
  try {
    const res = await llmFetch(null, "/v1/state/release-updates", {
      method: "POST",
      timeoutMs: 5_000,
    });
    if (!res.ok) console.warn(`[updates] announce returned ${res.status}; clients refresh on resync`);
  } catch {
    console.warn("[updates] announce failed; clients refresh on resync");
  }
}

/** What a client shows; a change in any of it is worth announcing. */
function shownKey(c: UpdateCheck): string {
  return [c.channel, c.installed, c.status, c.latest?.version ?? "", c.feedError ?? "", c.autoCheck].join("|");
}

async function readFeed(deps: DiscoveryDeps): Promise<{ releases: unknown[] | null; error: string | null }> {
  try {
    const res = await deps.fetch(RELEASE_FEED_URL, {
      headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "BawtHub-update-check" },
      redirect: "error",
      signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
    });
    if (!res.ok) {
      return { releases: null, error: res.status === 403 || res.status === 429
        ? "GitHub is limiting requests from this network right now; the next check will retry."
        : `GitHub answered HTTP ${res.status}.` };
    }
    const text = await res.text();
    if (text.length > MAX_FEED_BYTES) return { releases: null, error: "The release list was unexpectedly large." };
    const data: unknown = JSON.parse(text);
    if (!Array.isArray(data)) return { releases: null, error: "The release list wasn't in the expected format." };
    return { releases: data, error: null };
  } catch (err) {
    const name = err instanceof Error ? err.name : "";
    return { releases: null, error: name === "TimeoutError" ? "GitHub didn't answer in time." : "Couldn't reach GitHub." };
  }
}

let lastShown: string | null = null;
let running: Promise<UpdateCheck> | null = null;

/** What the stored check means for this install now. Never asks the feed. */
export async function currentUpdateCheck(deps: DiscoveryDeps = defaultDiscoveryDeps): Promise<UpdateCheck> {
  const [stored, channel, autoCheck] = await Promise.all([deps.readStored(), deps.readChannel(), deps.readAutoCheck()]);
  const installed = deps.installedVersion();
  if (!stored) {
    return { channel, installed, autoCheck, status: "not_checked", latest: null, checkedAt: null, feedError: null };
  }
  const { status, latest } = compareUpdate(stored.newest, installed, channel);
  return { channel, installed, autoCheck, status, latest, checkedAt: stored.checkedAt, feedError: stored.feedError };
}

/** Put a newer version in the bell and tell open windows when the result moved. */
export async function applyUpdateCheck(deps: DiscoveryDeps = defaultDiscoveryDeps): Promise<UpdateCheck> {
  const check = await currentUpdateCheck(deps);
  const key = shownKey(check);
  const changed = lastShown !== key;
  lastShown = key;
  if (check.status === "update_available" && check.latest) {
    try {
      for (const entityId of await deps.recipients()) await deps.notify(entityId, check.latest, check.channel);
    } catch (err) {
      // The entry is keyed, so the next check or restart retries without repeats.
      console.error("[updates] could not record the update notification:", err instanceof Error ? err.name : "unknown");
    }
  }
  if (changed) await deps.announce().catch(() => undefined);
  return check;
}

async function askFeed(deps: DiscoveryDeps, checkedAt: string): Promise<UpdateCheck> {
  const feed = await readFeed(deps);
  await deps.writeStored({
    checkedAt, newest: feed.releases ? newestPerChannel(feed.releases) : null, feedError: feed.error,
  });
  return applyUpdateCheck(deps);
}

/** Ask the feed now because the owner pressed a button. Joins a check already in flight. */
export function checkForUpdates(deps: DiscoveryDeps = defaultDiscoveryDeps): Promise<UpdateCheck> {
  running ??= askFeed(deps, deps.now().toISOString()).finally(() => { running = null; });
  return running;
}

/**
 * The automatic check. Asks the feed only when it is turned on and nothing
 * asked in the last day; otherwise it just applies the stored result. Returns
 * how long to wait before looking again.
 */
export async function runScheduledCheck(deps: DiscoveryDeps = defaultDiscoveryDeps): Promise<number> {
  if (!await deps.readAutoCheck()) return CHECK_INTERVAL_MS;
  const stored = await deps.readStored();
  const now = deps.now();
  const age = stored ? now.getTime() - Date.parse(stored.checkedAt) : Infinity;
  // A time in the future means the clock was wrong when it was saved: ask again.
  const due = age >= CHECK_INTERVAL_MS || age < 0;
  const next: StoredCheck = {
    checkedAt: now.toISOString(), newest: stored?.newest ?? null, feedError: stored ? stored.feedError : "The last check didn't finish.",
  };
  if (due && await deps.claim(stored, next)) {
    const c = await askFeed(deps, next.checkedAt);
    console.log(`[updates] ${c.status} (installed ${c.installed ?? "unknown"}, latest ${c.latest?.version ?? "none"}, ${c.channel})`);
    return CHECK_INTERVAL_MS;
  }
  await applyUpdateCheck(deps);
  return due ? CHECK_INTERVAL_MS : CHECK_INTERVAL_MS - age;
}

let reschedule: (() => void) | null = null;

/** Look again now, e.g. after the owner turned the automatic check on. */
export function rescheduleUpdateCheck(): void {
  reschedule?.();
}

/** Start the daily check. Returns a stop function. */
export function startUpdateDiscovery(deps: DiscoveryDeps = defaultDiscoveryDeps): () => void {
  let timer: ReturnType<typeof setTimeout>;
  let stopped = false;
  const arm = (delay: number) => {
    clearTimeout(timer);
    if (stopped) return;
    timer = setTimeout(() => {
      runScheduledCheck(deps).catch((err) => {
        console.error("[updates] check failed:", err instanceof Error ? err.name : "unknown");
        return DB_RETRY_MS;
      }).then(arm);
    }, delay);
    timer.unref?.();
  };
  arm(FIRST_CHECK_DELAY_MS);
  reschedule = () => arm(0);
  return () => { stopped = true; clearTimeout(timer); reschedule = null; };
}

/** For tests: forget what clients were last told. */
export function resetUpdateDiscoveryForTests(): void {
  lastShown = null;
  running = null;
}
