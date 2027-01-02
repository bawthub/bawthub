/**
 * TASK-4498: "Someone to talk to", Setup's path to a companion instead of a
 * coordinator. The server writes the prompt and decides what kind of bot runs it.
 */
import { useEffect, useMemo, useState } from "react";
import { modelPhotoUrl } from "@/app/avatar/AvatarThumb";
import { useBots } from "@/lib/useBots";
import { viewerTimeZone } from "@/lib/viewerTimeZone";
import type { FirstBotInput } from "./api";
import { EMPTY_DRAFT } from "./FirstBotPanel";
import { cleanFirstJob } from "./firstJob";
import { withFollowedId } from "./followedDraftId";
import { PENDING_BOT_STORAGE_KEY } from "./wizardStorage";

/** The avatars every install comes with. */
export const COMPANION_LOOKS = [
  { path: "/models/BawtHubWoman.vrm", label: "Woman in purple" },
  { path: "/models/BawtHubMan.vrm", label: "Man in blue" },
  { path: "/models/BawtHubFemale.vrm", label: "Pink creature" },
  { path: "/models/BawtHubMale.vrm", label: "Blue creature" },
] as const;

export const COMPANION_NAME_MAX = 32;
/** The server's limit too. */
export const COMPANION_ABOUT_MAX = 280;
export const COMPANION_STORAGE_KEY = "bawthub-setup-companion";

export interface CompanionDraft {
  name: string;
  /** The avatar's model path. */
  look: string;
  about: string;
}

const START: CompanionDraft = {
  name: "Luna",
  look: COMPANION_LOOKS[0].path,
  about: "A good listener with a dry sense of humor. Give advice only if I ask.",
};

export function readCompanion(storage: Pick<Storage, "getItem">): CompanionDraft {
  try {
    const { name, look, about } = (JSON.parse(storage.getItem(COMPANION_STORAGE_KEY) ?? "null") ?? {}) as Record<string, unknown>;
    return {
      name: typeof name === "string" ? name.slice(0, COMPANION_NAME_MAX) : START.name,
      look: COMPANION_LOOKS.find((option) => option.path === look)?.path ?? START.look,
      about: typeof about === "string" ? about.slice(0, COMPANION_ABOUT_MAX) : START.about,
    };
  } catch {
    return START;
  }
}

/** What Setup sends to make this companion. She says hello instead of starting a report. */
export function companionInput(draft: CompanionDraft, slug: string, endpointId: number | null): Omit<FirstBotInput, "voiceEnabled"> {
  return {
    endpointId,
    slug,
    name: draft.name,
    systemPrompt: "",
    companion: { about: draft.about.trim() },
    avatar: modelPhotoUrl(draft.look),
    firstJob: { topic: null, local_time: cleanFirstJob(null).local_time, timezone: viewerTimeZone() },
  };
}

/** The companion being filled in, kept across reloads, and the ID she would get now. */
export function useCompanion() {
  const [draft, setDraft] = useState<CompanionDraft>(() => readCompanion(window.localStorage));
  const { bots, isLoading } = useBots({ includeInactive: true });
  const { slug } = useMemo(() => withFollowedId({ ...EMPTY_DRAFT, name: draft.name }, bots,
    window.localStorage.getItem(PENDING_BOT_STORAGE_KEY)), [draft.name, bots]);
  useEffect(() => {
    window.localStorage.setItem(COMPANION_STORAGE_KEY, JSON.stringify(draft));
  }, [draft]);
  return { draft, setDraft, slug, idPending: isLoading };
}
