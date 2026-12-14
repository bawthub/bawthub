/**
 * Release update discovery for an installed BawtHub (TASK-2532).
 *
 * The server reads the official release feed at startup and every few hours
 * (browsers never poll), compares the newest eligible release for the
 * install's channel with the version baked into this frontend image, and puts
 * one bell entry per newer version in each default recipient's notifications.
 * The dedupe key is the bell's own unique (recipient, turnId), so restarts and
 * repeated checks never add a second entry. Nothing is ever installed from
 * here: Settings → Updates shows the supported update command.
 */
import { prisma } from "../prisma";
import { releaseInfo } from "../releaseInfo";
import { defaultNotificationRecipients } from "../notificationRecipients";
import { publishNotificationRows } from "../notificationEvents";
import { resolveLlmUrl } from "../llmUrl";
import {
  RELEASE_FEED_URL, isUpdateChannel, selectUpdate, updateNotificationTurnId,
  type FeedRelease, type UpdateChannel, type UpdateStatus,
} from "./releaseFeed";

export const UPDATE_SETTINGS_ENTITY = "_global";
export const UPDATE_CHANNEL_KEY = "updates.channel";
export const UPDATES_PATH = "/settings/updates";
export const UPDATE_BOT_ID = "updates";

const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const FIRST_CHECK_DELAY_MS = 30 * 1000;
const FEED_TIMEOUT_MS = 15 * 1000;
const MAX_FEED_BYTES = 2 * 1024 * 1024;

export type UpdateCheck = {
  channel: UpdateChannel;
  installed: string | null;
  status: UpdateStatus;
  latest: FeedRelease | null;
  checkedAt: string;
  /**
   * Why the feed was unavailable, in plain words; null otherwise. Not named
   * `error`: the client treats a response `error` field as a failed request.
   */
  feedError: string | null;
};

export type DiscoveryDeps = {
  fetch: typeof fetch;
  installedVersion: () => string | null;
  readChannel: () => Promise<UpdateChannel>;
  recipients: () => Promise<string[]>;
  notify: (entityId: string, release: FeedRelease, channel: UpdateChannel) => Promise<void>;
  /** Tell connected clients (Settings › Updates and the bell) to refetch. */
  announce: () => Promise<void>;
  now: () => Date;
};

export async function readUpdateChannel(): Promise<UpdateChannel> {
  const row = await prisma.userPreference.findUnique({
    where: { entityId_key: { entityId: UPDATE_SETTINGS_ENTITY, key: UPDATE_CHANNEL_KEY } },
  });
  return isUpdateChannel(row?.value) ? row.value : "stable";
}

export async function writeUpdateChannel(channel: UpdateChannel): Promise<void> {
  await prisma.userPreference.upsert({
    where: { entityId_key: { entityId: UPDATE_SETTINGS_ENTITY, key: UPDATE_CHANNEL_KEY } },
    create: { entityId: UPDATE_SETTINGS_ENTITY, key: UPDATE_CHANNEL_KEY, value: channel },
    update: { value: channel },
  });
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
    const res = await fetch(`${(await resolveLlmUrl()).replace(/\/+$/, "")}/v1/state/release-updates`, {
      method: "POST",
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) console.warn(`[updates] announce returned ${res.status}; clients refresh on resync`);
  } catch {
    console.warn("[updates] announce failed; clients refresh on resync");
  }
}

/** What a client shows; a change in any of it is worth announcing. */
function shownKey(c: UpdateCheck): string {
  return [c.channel, c.installed, c.status, c.latest?.version ?? "", c.feedError ?? ""].join("|");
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

let last: UpdateCheck | null = null;
let running: Promise<UpdateCheck> | null = null;

/** The latest check result, if any has run in this process. */
export function lastUpdateCheck(): UpdateCheck | null {
  return last;
}

/**
 * Run one check and notify about a newer version. Joins a check already in
 * flight, unless `fresh` (after a channel change): then it runs after it.
 */
export function checkForUpdates(
  deps: DiscoveryDeps = defaultDiscoveryDeps, { fresh = false }: { fresh?: boolean } = {},
): Promise<UpdateCheck> {
  if (running && !fresh) return running;
  const previous = running?.catch(() => null) ?? Promise.resolve(null);
  const next: Promise<UpdateCheck> = previous.then(() => runCheck(deps)).finally(() => {
    if (running === next) running = null;
  });
  running = next;
  return next;
}

async function runCheck(deps: DiscoveryDeps): Promise<UpdateCheck> {
  const channel = await deps.readChannel().catch(() => "stable" as const);
  const installed = deps.installedVersion();
  const feed = await readFeed(deps);
  const selection = selectUpdate(feed.releases, installed, channel);
  const check: UpdateCheck = {
    channel, installed, status: selection.status, latest: selection.latest,
    checkedAt: deps.now().toISOString(), feedError: feed.error,
  };
  const changed = !last || shownKey(last) !== shownKey(check);
  last = check;
  if (check.status === "update_available" && check.latest) {
    try {
      for (const entityId of await deps.recipients()) await deps.notify(entityId, check.latest, channel);
    } catch (err) {
      // The next check retries; the entry is keyed, so a retry adds nothing twice.
      console.error("[updates] could not record the update notification:", err instanceof Error ? err.name : "unknown");
    }
  }
  if (changed) await deps.announce().catch(() => undefined);
  return check;
}

/** Start the startup + every-few-hours check. Returns a stop function. */
export function startUpdateDiscovery(deps: DiscoveryDeps = defaultDiscoveryDeps): () => void {
  const run = () => {
    checkForUpdates(deps).then((c) => {
      console.log(`[updates] ${c.status} (installed ${c.installed ?? "unknown"}, latest ${c.latest?.version ?? "none"}, ${c.channel})`);
    }).catch((err) => console.error("[updates] check failed:", err instanceof Error ? err.name : "unknown"));
  };
  const first = setTimeout(run, FIRST_CHECK_DELAY_MS);
  const every = setInterval(run, CHECK_INTERVAL_MS);
  first.unref?.();
  every.unref?.();
  return () => { clearTimeout(first); clearInterval(every); };
}

/** For tests: forget the cached result. */
export function resetUpdateDiscoveryForTests(): void {
  last = null;
  running = null;
}
