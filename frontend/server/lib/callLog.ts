/**
 * TASK-4083: a call's audio reports outlive the web server.
 *
 * `/api/clog` keeps entries in memory and the container's log, and both go when
 * the container is replaced. The ones about a call's audio are also stored, for
 * the signed-in caller, and dropped after KEEP_DAYS.
 */
import { prisma } from "./prisma";

const KEEP_DAYS = 14;
const DAY_MS = 86_400_000;
const PRUNE_EVERY_MS = 3_600_000;
/** `[tag] {json}`: the page's reports (callAudioDiagnostics.ts) and the phone apps' own. */
const TAG = /^\[(callaudio|callroute|callstart|callstop|callws|callnative|iosapp)\] /;

export interface CallLogLine { ts: number; text: string; ua?: string }

let prunedAt = 0;

/** Never throws: losing a report must not fail the request that carried it. */
export async function keepCallLog(userId: string, lines: CallLogLine[], now = Date.now()): Promise<void> {
  const data = lines.flatMap(({ ts, text, ua }) => {
    const tag = TAG.exec(text)?.[1];
    if (!tag) return [];
    // A phone with a wrong clock still gets a storable date.
    const at = new Date(Math.abs(ts - now) < KEEP_DAYS * DAY_MS ? ts : now);
    return [{ at, userId, tag, text: text.slice(tag.length + 3), ua }];
  });
  if (!data.length) return;
  try {
    await prisma.callLogEntry.createMany({ data });
    if (now - prunedAt > PRUNE_EVERY_MS) {
      prunedAt = now;
      await prisma.callLogEntry.deleteMany({ where: { receivedAt: { lt: new Date(now - KEEP_DAYS * DAY_MS) } } });
    }
  } catch (err) {
    console.error("[clog] call log not stored:", err);
  }
}
