/** The verdict as a non-admin may read it: every row and status, without the text that belongs to whoever set a check up. */
import type { HealthCheckChild, HealthCheckResult, SystemHealthPayload } from "@/lib/systemHealth";
import { readRoster, type IsPrivate } from "../hiddenBots";
import { evaluateProvider, failingChildren } from "./evaluate";

/** An admin-made check's failure in our own words; its full text can quote an address, a reply or someone's bell. */
function plainFailure(reason: string): string {
  return reason.match(/^(?:HTTP \d{3}|unreachable)/)?.[0] ?? "Not working";
}

/** One part of a check without the private bots it names. */
function childForNonAdmin(child: HealthCheckChild, hidden: IsPrivate): HealthCheckChild {
  // llm-bawt names a bot's failed memory update after the bot.
  const [part, bot] = child.name.split(":");
  if (part === "memory_update" && bot && hidden(bot)) return { ...child, name: part, reason: null };
  if (!child.items) return child;
  const items = child.items.filter((item) => !hidden(item.target) && !hidden(item.sender));
  const dropped = child.items.length - items.length;
  if (!dropped && (child.item_count ?? 0) <= child.items.length) return child;
  // The reason line names deliveries too, and past the rows shown any of them may be a private bot's.
  return { ...child, items, item_count: items.length, reason: child.reason === null ? null : `${items.length} waiting` };
}

function checkForNonAdmin(check: HealthCheckResult, hidden: IsPrivate): HealthCheckResult {
  if (check.children) {
    const children = check.children.map((child) => childForNonAdmin(child, hidden));
    return { ...check, children, reason: failingChildren(children) };
  }
  // A server-URL provider's detail names the server's address, and its reason repeats it.
  if (check.provider?.endpoint) {
    const provider = { ...check.provider, detail: null };
    return { ...check, provider, reason: check.reason === null ? null : evaluateProvider(provider).reason };
  }
  if ((check.kind === "http" || check.kind === "alert") && check.status !== "ok" && check.reason !== null) {
    return { ...check, reason: plainFailure(check.reason) };
  }
  return check;
}

/** A copy: the payload passed in is cached and shared with admins and bots. */
export async function healthForNonAdmin(payload: SystemHealthPayload): Promise<SystemHealthPayload> {
  const namesBots = payload.checks.some((check) => check.children?.some((child) => child.items || child.name.startsWith("memory_update:")));
  // Health still has to answer when llm-bawt can't say which bots are private: then no bot is named.
  const hidden: IsPrivate = namesBots ? await readRoster().then((roster) => roster.isPrivate, () => () => true) : () => false;
  return { ...payload, checks: payload.checks.map((check) => checkForNonAdmin(check, hidden)) };
}
