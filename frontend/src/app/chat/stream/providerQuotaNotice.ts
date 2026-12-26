/**
 * TASK-3708: provider credit/quota failures go to Events and the bell.
 *
 * A turn that dies on a spent provider (API credit too low, subscription
 * limit hit, insufficient_quota, out of credits) reaches chat as a stream
 * error or an in-band warning. Chat paints that as a local "❌" bubble only:
 * no turn error, no ledger row, gone after a reload. Every such bubble also
 * records one shared notification naming the bot and its model/endpoint, so it
 * can be found later. The bubble owns the live view (historyOnly); repeats for
 * the same bot coalesce on one dedupe key and one bell entry.
 */
import { notify } from "@/lib/notifications/notify";
import { fetchLatestTurnModel } from "../turnLogs";

const QUOTA_RE = new RegExp([
  String.raw`credit balance`,
  String.raw`out[ _]of[ _](?:extra[ _]usage|credits?|funds)`,
  String.raw`insufficient[ _](?:quota|funds|credits?|balance)`,
  String.raw`usage[ _]limit`,
  String.raw`usage[ _]exhausted`,
  String.raw`quota (?:exceeded|exhausted|reached)`,
  String.raw`you(?:'|’)ve hit your [\w .-]*limit`,
  String.raw`(?:balance|credits?) (?:is |are )?(?:too low|exhausted|depleted)`,
  String.raw`billing (?:is )?not (?:enabled|active)`,
].join("|"), "i");

export function isProviderQuotaText(text: string | null | undefined): boolean {
  return !!text && QUOTA_RE.test(text);
}

export const providerQuotaDedupeKey = (botId: string) => `provider-quota:${botId}`;

/** Records the notice when `text` is a provider credit/quota failure. */
export async function recordProviderQuotaNotice(
  botId: string, text: string | null | undefined,
  lookupModel: (botId: string) => Promise<string | null> = fetchLatestTurnModel,
): Promise<boolean> {
  if (!botId || !isProviderQuotaText(text)) return false;
  const model = await lookupModel(botId);
  const detail = String(text).replace(/^❌\s*/, "").trim();
  notify.warning(`${botId}${model ? ` (${model})` : ""}: provider credit or usage limit reached. ${detail}`, {
    title: `${botId} · Provider credit/limit`,
    source: "Provider quota",
    dedupeKey: providerQuotaDedupeKey(botId),
    historyOnly: true,
    persist: true,
    botId,
  });
  return true;
}
