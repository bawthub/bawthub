/** TASK-4741: the avatars pinned to bots, as each user saved them (src/lib/avatarPins.ts). */
import { avatarPins } from "@/lib/avatarPins";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";
import { removePreferenceEntries } from "./preferenceEntry";
import { prisma } from "./prisma";
import { publishAvatarModelChanged } from "./taskWrites/publish";

export function parsePins(raw: string | null | undefined) {
  try {
    return avatarPins(raw ? JSON.parse(raw) : null);
  } catch {
    return {};
  }
}

/** A deleted avatar's bots go back to their user's default. */
export async function unpinDeletedAvatar(modelPath: string): Promise<void> {
  const rows = await prisma.userPreference.findMany({ where: { key: ACCOUNT_PREF_KEYS.avatarPins } });
  for (const row of rows) {
    const bots = Object.entries(parsePins(row.value)).flatMap(([bot, path]) => path === modelPath ? [bot] : []);
    if (!bots.length) continue;
    await removePreferenceEntries(row.entityId, row.key, bots);
    for (const bot of bots) await publishAvatarModelChanged(row.entityId, null, { bot, scope: "pin" });
  }
}
