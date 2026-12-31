/**
 * TASK-4894: tell people's phones when something critical goes down, and when
 * it is back.
 *
 * One outage is one notification: checks of the same group that fail together
 * (every voice check when the graphics card drops) are one outage, and it ends
 * when all of them are back. An outage has to last PUSH_AFTER_MS first, so a
 * restart stays quiet. Providers are left out, as on Home: a bot's fallback
 * covers them and Settings shows them.
 *
 * `pushedAt` / `recoveryPushedAt` on the episode are claimed before sending, so
 * two servers can't both send, and given back when nothing got out, so the next
 * run tries again.
 *
 * Runs only on the monitor writer (BAWTHUB_MONITORS_WRITER).
 */
import type { MonitorEpisode } from "@prisma/client";
import { prisma } from "./prisma";
import { defaultNotificationRecipients } from "./notificationRecipients";
import { pushToUsers, type PushMessage, type PushOutcome } from "./webPush";
import { healthForNonAdmin } from "./systemHealth/nonAdmin";
import { formatDurationWords } from "@/lib/dates";
import type { HealthCheckResult } from "@/lib/systemHealth";

export const PUSH_AFTER_MS = 3 * 60_000;
const REASON_MAX = 200;

type Deps = {
  recipients?: () => Promise<string[]>;
  push?: (userIds: string[], message: PushMessage) => Promise<Pick<PushOutcome, "sent" | "failed">>;
  now?: () => Date;
};

type Down = { episode: MonitorEpisode; check: HealthCheckResult };

/** "Voice pipeline" for one check, "Voice" when several of the group went. */
const subject = (group: string, members: Down[]) => (members.length === 1 ? members[0].check.name : group);

const PIPELINE_PARTS: Record<string, string> = {
  tts: "Speaking has stopped: the voice engine isn't making any sound.",
  stt: "Listening has stopped: the speech engine isn't processing audio.",
  llm: "Voice can't reach the app that writes the replies.",
};
const VOICE_SERVICES: Record<string, string> = {
  "voice.tts": "The service that reads replies aloud failed its health check.",
  "voice.stt": "The service that turns speech into text failed its health check.",
  "voice.backend": "The service that runs calls and dictation failed its health check.",
};

/** What stopped, in plain words. The built-in voice checks get fixed sentences,
 * never their diagnostics; the pipeline's says most, so it goes first. */
function explain(checks: HealthCheckResult[]): string {
  const pipeline = checks.find((c) => c.slug === "voice.pipeline");
  if (pipeline) {
    const parts = (pipeline.children ?? []).filter((c) => c.status === "down").flatMap((c) => PIPELINE_PARTS[c.name] ?? []);
    if (parts.length > 0) return parts.join(" ");
    if (!pipeline.children) return "The voice service isn't answering.";
  }
  const service = checks.find((c) => VOICE_SERVICES[c.slug]);
  if (service) return VOICE_SERVICES[service.slug];
  return checks.find((c) => c.reason)?.reason ?? "Not working";
}

/** `checks` is the latest result of every enabled check; a silenced one carries `muted`. */
export async function sendMonitorPushes(checks: HealthCheckResult[], deps: Deps = {}): Promise<void> {
  const bySlug = new Map(checks.filter((c) => c.critical && c.kind !== "provider" && !c.advisory).map((c) => [c.slug, c]));
  if (bySlug.size === 0) return;
  const now = (deps.now ?? (() => new Date()))();
  const episodes = await prisma.monitorEpisode.findMany({
    where: {
      slug: { in: [...bySlug.keys()] },
      OR: [{ openSlug: { not: null } }, { pushedAt: { not: null }, recoveryPushedAt: null }],
    },
    orderBy: { openedAt: "asc" },
  });
  const groups = new Map<string, Down[]>();
  for (const episode of episodes) {
    const check = bySlug.get(episode.slug)!;
    groups.set(check.group, [...(groups.get(check.group) ?? []), { episode, check }]);
  }

  /** Send to everyone; false when no device got it but one should have. */
  const send = async (message: PushMessage): Promise<boolean> => {
    try {
      const outcome = await (deps.push ?? pushToUsers)(await (deps.recipients ?? defaultNotificationRecipients)(), message);
      return outcome.sent > 0 || outcome.failed === 0;
    } catch (error) {
      console.warn("[monitors] push failed:", error instanceof Error ? error.message : error);
      return false;
    }
  };

  for (const [group, members] of groups) {
    const told = members.filter((m) => m.episode.pushedAt && !m.episode.recoveryPushedAt);
    const downNow = members.filter((m) => m.episode.openSlug && m.check.status === "down" && !m.check.muted);
    const due = downNow.filter((m) => !m.episode.pushedAt && now.getTime() - m.episode.openedAt.getTime() >= PUSH_AFTER_MS);
    const url = "/ops/system";
    const tag = `monitor:${group}`;

    if (due.length > 0) {
      const claim = { id: { in: due.map((m) => m.episode.id) }, pushedAt: null };
      const claimed = await prisma.monitorEpisode.updateMany({ where: claim, data: { pushedAt: now } });
      // Part of an outage already told, or another server is telling it.
      if (told.length > 0 || claimed.count === 0) continue;
      // Everyone gets it, so it says no more than a non-admin may read.
      const shown = await healthForNonAdmin({ status: "down", checkedAt: now.toISOString(), summary: { ok: 0, degraded: 0, down: downNow.length }, checks: downNow.map((m) => m.check) });
      const sent = await send({ title: `${subject(group, downNow)} is down`, body: explain(shown.checks).slice(0, REASON_MAX), url, tag, urgency: "high" });
      if (!sent) await prisma.monitorEpisode.updateMany({ where: { id: claim.id, pushedAt: now }, data: { pushedAt: null } });
    } else if (told.length > 0 && downNow.length === 0 && told.every((m) => m.episode.closedAt)) {
      const ids = { in: told.map((m) => m.episode.id) };
      const claimed = await prisma.monitorEpisode.updateMany({ where: { id: ids, recoveryPushedAt: null }, data: { recoveryPushedAt: now } });
      if (claimed.count === 0) continue;
      const from = Math.min(...told.map((m) => m.episode.openedAt.getTime()));
      const to = Math.max(...told.map((m) => m.episode.closedAt!.getTime()));
      const sent = await send({ title: `${subject(group, told)} is back up`, body: `It was down for ${formatDurationWords((to - from) / 1000)}.`, url, tag });
      if (!sent) await prisma.monitorEpisode.updateMany({ where: { id: ids, recoveryPushedAt: now }, data: { recoveryPushedAt: null } });
    }
  }
}
