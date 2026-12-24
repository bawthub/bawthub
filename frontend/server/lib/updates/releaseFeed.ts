/**
 * Which published BawtHub release an install could update to (TASK-2532).
 * Pure; no network or database.
 *
 * The feed is the fixed official publisher's GitHub releases list. A release is
 * eligible only when it is published (not a draft), tagged `vX.Y.Z` or
 * `vX.Y.Z-rc.N`, and GitHub reports it immutable, so its tag and files can't
 * change after the fact. The stable channel takes non-prereleases only; the
 * preview channel takes both. Version rules match deploy/tenant-release.py.
 */

export const UPDATE_CHANNELS = ["stable", "preview"] as const;
export type UpdateChannel = (typeof UPDATE_CHANNELS)[number];

export function isUpdateChannel(value: unknown): value is UpdateChannel {
  return typeof value === "string" && (UPDATE_CHANNELS as readonly string[]).includes(value);
}

/** The official publisher. Fixed: an owner can't point an install at another feed. */
export const RELEASE_FEED_REPO = "bawthub/bawthub";
export const RELEASE_FEED_URL = `https://api.github.com/repos/${RELEASE_FEED_REPO}/releases?per_page=50`;

const VERSION = /^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})(?:-rc\.([1-9][0-9]{0,8}))?$/;
const MAX_NOTES = 12 * 1024;

/** [major, minor, patch, isFinal (1) or rc (0), rc number]; null when not a release version. */
export function versionRank(version: string): number[] | null {
  const m = VERSION.exec(version);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : 0, Number(m[4] ?? 0)];
}

export function compareRanks(a: number[], b: number[]): number {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

export type FeedRelease = {
  version: string;
  channel: UpdateChannel;
  name: string;
  notes: string;
  url: string;
  publishedAt: string | null;
};

/** One GitHub release record, or null when it isn't an eligible release. */
export function parseFeedRelease(raw: unknown): FeedRelease | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (r.draft !== false || r.immutable !== true || typeof r.prerelease !== "boolean") return null;
  const tag = typeof r.tag_name === "string" ? r.tag_name : "";
  if (!tag.startsWith("v")) return null;
  const version = tag.slice(1);
  const rank = versionRank(version);
  if (!rank) return null;
  // A prerelease must carry an rc version and a final version must not, as
  // tenant-release.py's validate_version_channel requires.
  const channel: UpdateChannel = r.prerelease ? "preview" : "stable";
  if ((rank[3] === 1) !== (channel === "stable")) return null;
  // Built from the fixed publisher and tag, never taken from the record.
  const url = `https://github.com/${RELEASE_FEED_REPO}/releases/tag/${tag}`;
  const body = typeof r.body === "string" ? r.body : "";
  return {
    version,
    channel,
    name: typeof r.name === "string" && r.name.trim() ? r.name.trim().slice(0, 200) : `BawtHub ${tag}`,
    notes: body.length > MAX_NOTES ? `${body.slice(0, MAX_NOTES)}…` : body,
    url,
    publishedAt: typeof r.published_at === "string" ? r.published_at : null,
  };
}

export type UpdateStatus =
  /** The feed was never asked. */
  | "not_checked"
  /** The feed couldn't be read. */
  | "unavailable"
  /** The feed has no eligible release for this channel. */
  | "no_eligible_release"
  /** This install doesn't know its own version (dev build or older install). */
  | "installed_unknown"
  | "update_available"
  | "up_to_date";

export type UpdateSelection = { status: UpdateStatus; latest: FeedRelease | null };

/** The newest eligible release each channel offers. */
export type NewestReleases = Record<UpdateChannel, FeedRelease | null>;

export function newestPerChannel(releases: unknown[]): NewestReleases {
  const newest: NewestReleases = { stable: null, preview: null };
  const newer = (a: FeedRelease, b: FeedRelease | null) =>
    !b || compareRanks(versionRank(a.version)!, versionRank(b.version)!) > 0;
  for (const raw of releases) {
    const release = parseFeedRelease(raw);
    if (!release) continue;
    if (release.channel === "stable" && newer(release, newest.stable)) newest.stable = release;
    // The preview channel takes both.
    if (newer(release, newest.preview)) newest.preview = release;
  }
  return newest;
}

/**
 * The channel's newest release compared to the installed version. `newest ===
 * null` means the feed couldn't be read. An unknown installed version may show
 * the candidate but is never "up to date".
 */
export function compareUpdate(
  newest: NewestReleases | null, installed: string | null, channel: UpdateChannel,
): UpdateSelection {
  if (newest === null) return { status: "unavailable", latest: null };
  const latest = newest[channel];
  const latestRank = latest ? versionRank(latest.version) : null;
  if (!latest || !latestRank) return { status: "no_eligible_release", latest: null };
  const installedRank = installed ? versionRank(installed.replace(/^v/, "")) : null;
  if (!installedRank) return { status: "installed_unknown", latest };
  return { status: compareRanks(latestRank, installedRank) > 0 ? "update_available" : "up_to_date", latest };
}

/** `newestPerChannel` and `compareUpdate` in one step. */
export function selectUpdate(
  releases: unknown[] | null, installed: string | null, channel: UpdateChannel,
): UpdateSelection {
  return compareUpdate(releases && newestPerChannel(releases), installed, channel);
}

/**
 * The bell entry's per-recipient dedupe key: one entry per version, whatever
 * channel found it, so switching channels never repeats a notice.
 */
export function updateNotificationTurnId(version: string): string {
  return `release-update:${version}`;
}
