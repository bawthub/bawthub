/**
 * Moshi voice library (TASK-1767): which kyutai/tts-voices files the voice
 * browser offers, and how each library's files become catalog rows.
 *
 * The Moshi server only knows voices that have a precomputed embedding next
 * to the source audio (`<path>` + embedding suffix). Any other path silently
 * falls back to the server's default voice, so only embedded files become
 * Moshi rows. A WAV without one (e.g. VCTK `_enhanced`, TASK-1791) is still
 * a usable reference recording: it is offered as clone-only, for Pocket.
 *
 * The suffix is not a constant here: the voice backend owns it
 * (bawthub/tts/moshi_embeddings.py) and serves it as
 * `moshi_embedding_suffix` on GET /v1/tts/admin/config.
 */

import { speakerFacts, type VoiceGender } from "./voiceSpeakers";

export const HF_API_BASE = "https://huggingface.co/api/models/kyutai/tts-voices/tree/main";
export const HF_RESOLVE_BASE = "https://huggingface.co/kyutai/tts-voices/resolve/main";

const AUDIO_EXT = /\.(wav|mp3)$/i;
const WAV_EXT = /\.wav$/i;

export type HfFile = {
  path: string;
  size?: number;
  type?: string; // "file" | "directory" (recursive listings include both)
};

export type VoiceEntry = {
  path: string;   // e.g. "vctk/p225_023.wav", passed to the server as-is
  id: string;     // catalog voice id saved on add
  label: string;  // e.g. "p225"
  category: MoshiLibraryKey | "local";
  group: string;  // section heading in grouped tabs
  /** False: no Moshi embedding, so it can only be cloned via Pocket. */
  moshiReady: boolean;
  /** Where the reference WAV downloads from; default: the HF resolve URL. */
  referenceUrl?: string;
  /** Provenance shown at consent and stored on a clone; default: the HF path. */
  sourceLabel?: string;
  /** Speaker facts from the corpus metadata (TASK-2993), when published. */
  gender?: VoiceGender;
  accent?: string;
};

/** Where a recording came from, as consent shows it and a clone stores it. */
export const referenceSource = (voice: VoiceEntry) => voice.sourceLabel ?? `kyutai/tts-voices ${voice.path}`;

export type MoshiLibraryKey = "vctk" | "expresso" | "kyutai" | "ears";

export type MoshiLibrary = {
  key: MoshiLibraryKey;
  label: string;
  /** Folder under the repo root. */
  dir: string;
  /** Recursive listings reach per-speaker / per-source subfolders. */
  recursive: boolean;
  /** Grid of single rows (false) or sections by `group` (true). */
  grouped: boolean;
  parse: (files: HfFile[], dir: string, embeddingSuffix: string) => VoiceEntry[];
};

type VoiceFile = HfFile & { moshiReady: boolean };

/** Offerable audio: embedded files (real Moshi voices) plus WAVs without an
 *  embedding, which Pocket can still clone from. Embeddings themselves and
 *  embedding-less MP3s (Pocket takes WAV only) are dropped. */
export function offerableVoiceFiles(files: readonly HfFile[], embeddingSuffix: string): VoiceFile[] {
  const paths = new Set(files.map((f) => f.path));
  return files.flatMap((f) => {
    if ((f.type ?? "file") !== "file" || !AUDIO_EXT.test(f.path)) return [];
    const moshiReady = paths.has(f.path + embeddingSuffix);
    return moshiReady || WAV_EXT.test(f.path) ? [{ ...f, moshiReady }] : [];
  });
}

const fileName = (path: string) => path.split("/").pop() ?? path;
const stem = (path: string) => fileName(path).replace(AUDIO_EXT, "");
/** Clone-only twins of a Moshi voice ("_enhanced") need a distinct label. */
const enhancedTag = (path: string, label: string) =>
  /_enhanced$/i.test(stem(path)) && !/enhanced/i.test(label) ? `${label} · enhanced` : label;
const byGroupThenLabel = (a: VoiceEntry, b: VoiceEntry) =>
  a.group.localeCompare(b.group) || a.label.localeCompare(b.label);

export function parseVctk(files: HfFile[], _dir: string, embeddingSuffix: string): VoiceEntry[] {
  return offerableVoiceFiles(files, embeddingSuffix)
    .map((f) => {
      const speaker = stem(f.path).replace(/_enhanced$/i, "").replace(/_\d+$/, ""); // "p225_023" → "p225"
      const { gender, accent, region } = speakerFacts("vctk", speaker.toLowerCase());
      const place = region ?? accent;
      // Id = file stem: existing curated rows and bot profiles reference it.
      return {
        path: f.path, id: stem(f.path), label: enhancedTag(f.path, place ? `${speaker} · ${place}` : speaker),
        category: "vctk" as const, group: speaker, moshiReady: f.moshiReady, gender, accent,
      };
    })
    .sort((a, b) => a.label.localeCompare(b.label));
}

export function parseExpresso(files: HfFile[], _dir: string, embeddingSuffix: string): VoiceEntry[] {
  const entries = offerableVoiceFiles(files, embeddingSuffix).map((f) => {
    // "ex03-ex01_angry_001_channel1_201s": a conversation between ex03 and
    // ex01; channel 1 is the first-named speaker (kyutai/tts-voices README).
    const [pair = "", rawStyle = stem(f.path), take = "", channel = ""] = stem(f.path).split("_");
    const [first, second] = pair.split("-");
    const speaker = (channel === "channel2" ? second : first) || pair;
    const partner = (channel === "channel2" ? first : second) || "";
    const style = rawStyle.replace(/-/g, " / ");
    const { gender } = speakerFacts("expresso", speaker);
    const entry: VoiceEntry = {
      path: f.path, id: stem(f.path), label: enhancedTag(f.path, `${speaker} · ${style}`),
      category: "expresso", group: style, moshiReady: f.moshiReady, gender,
    };
    return { entry, partner, take };
  });
  // The same speaker and style can come from two conversations or takes:
  // name the partner, then the take, until each label is unique.
  for (const extra of [(e: (typeof entries)[number]) => `with ${e.partner}`, (e: (typeof entries)[number]) => `take ${Number(e.take)}`]) {
    const counts = new Map<string, number>();
    for (const e of entries) counts.set(e.entry.label, (counts.get(e.entry.label) ?? 0) + 1);
    for (const e of entries) if ((counts.get(e.entry.label) ?? 0) > 1) e.entry.label += ` (${extra(e)})`;
  }
  return entries.map((e) => e.entry).sort(byGroupThenLabel);
}

/** Readable name from a free-form file stem: drops a numeric source-id prefix
 *  ("440565_") and a doubled "wav" from mp3 re-encodes ("educationwav"). */
export function readableStem(raw: string): string {
  return raw
    .replace(/^\d+_/, "")
    .replace(/(?<=[a-z])wav$/i, "")
    .replace(/[-_]+/g, " ")
    .trim();
}

/** Path below the library folder with "/" → "_": unique across the repo
 *  once prefixed, unlike bare stems ("unmute-prod-website/p329_022" vs VCTK). */
function namespacedId(prefix: string, dir: string, path: string): string {
  const rel = path.slice(dir.length + 1).replace(AUDIO_EXT, "");
  return `${prefix}_${rel.replace(/\//g, "_")}`;
}

export const KYUTAI_PICKS_FEATURED = "featured";

export function parseKyutaiPicks(files: HfFile[], dir: string, embeddingSuffix: string): VoiceEntry[] {
  return offerableVoiceFiles(files, embeddingSuffix)
    .map((f) => {
      const rel = f.path.slice(dir.length + 1).split("/");
      const group = rel.length > 1 ? rel.slice(0, -1).join("/") : KYUTAI_PICKS_FEATURED;
      return {
        path: f.path,
        id: namespacedId("kyutai", dir, f.path),
        label: readableStem(stem(f.path)) || stem(f.path),
        category: "kyutai" as const,
        group,
        moshiReady: f.moshiReady,
      };
    })
    .sort((a, b) =>
      Number(b.group === KYUTAI_PICKS_FEATURED) - Number(a.group === KYUTAI_PICKS_FEATURED) || byGroupThenLabel(a, b));
}

export const EARS_FREEFORM = "freeform";

export function parseEars(files: HfFile[], dir: string, embeddingSuffix: string): VoiceEntry[] {
  return offerableVoiceFiles(files, embeddingSuffix)
    .map((f) => {
      const rel = f.path.slice(dir.length + 1).split("/");
      const speaker = rel.length > 1 ? rel[0] : "";
      // "emo_anger_freeform" → "anger"; anything else is plain freeform speech.
      const emotion = /^emo_(.+?)_freeform$/.exec(stem(f.path))?.[1];
      const group = emotion ?? EARS_FREEFORM;
      const { gender, accent } = speakerFacts("ears", speaker);
      return {
        path: f.path,
        id: namespacedId("ears", dir, f.path),
        label: enhancedTag(f.path, [speaker, emotion].filter(Boolean).join(" · ") || stem(f.path)),
        category: "ears" as const,
        group,
        moshiReady: f.moshiReady,
        gender,
        accent,
      };
    })
    .sort((a, b) => Number(b.group === EARS_FREEFORM) - Number(a.group === EARS_FREEFORM) || byGroupThenLabel(a, b));
}

export const MOSHI_LIBRARIES: readonly MoshiLibrary[] = [
  { key: "vctk", label: "VCTK", dir: "vctk", recursive: false, grouped: false, parse: parseVctk },
  { key: "expresso", label: "Expresso", dir: "expresso", recursive: false, grouped: true, parse: parseExpresso },
  { key: "kyutai", label: "Kyutai picks", dir: "unmute-prod-website", recursive: true, grouped: true, parse: parseKyutaiPicks },
  { key: "ears", label: "EARS", dir: "ears", recursive: true, grouped: true, parse: parseEars },
];

/** Next-page URL from an RFC 8288 Link header (the HF tree API paginates). */
export function nextPageUrl(link: string | null): string | null {
  if (!link) return null;
  for (const part of link.split(",")) {
    const m = /<([^>]+)>\s*;\s*rel="?next"?/.exec(part);
    if (m) return m[1];
  }
  return null;
}

/** Full listing of one library folder, following pagination. */
export async function fetchLibraryFiles(
  lib: Pick<MoshiLibrary, "dir" | "recursive" | "label">,
  fetchImpl: typeof fetch = fetch,
): Promise<HfFile[]> {
  const files: HfFile[] = [];
  let url: string | null = `${HF_API_BASE}/${lib.dir}${lib.recursive ? "?recursive=true" : ""}`;
  while (url) {
    const res = await fetchImpl(url);
    if (!res.ok) throw new Error(`${lib.label} fetch failed (${res.status})`);
    files.push(...((await res.json()) as HfFile[]));
    url = nextPageUrl(res.headers.get("link"));
  }
  return files;
}

/** Pocket's voice-id rule (bawthub/tts/pocket_admin.py): lowercase letter,
 *  then up to 63 of [a-z0-9_-]. Library ids map onto it deterministically. */
export function pocketVoiceId(voice: VoiceEntry): string {
  const slug = voice.id.toLowerCase().replace(/[^a-z0-9_-]+/g, "_");
  return (/^[a-z]/.test(slug) ? slug : `v_${slug}`).slice(0, 64);
}

/** Download a library recording as a Pocket reference (preview or clone). */
export async function fetchReference(voice: VoiceEntry, fetchFn: typeof fetch = fetch): Promise<File> {
  const res = await fetchFn(voice.referenceUrl ?? `${HF_RESOLVE_BASE}/${voice.path}`);
  if (!res.ok) throw new Error(`Could not download ${voice.path} (${res.status})`);
  const blob = await res.blob();
  if (!blob.size || blob.size > 10 * 1024 * 1024) throw new Error(`${voice.path} is empty or over Pocket's 10 MiB limit`);
  return new File([blob], "reference.wav", { type: "audio/wav" });
}

/** Build Pocket's register form for a library recording. Consent is the
 *  caller's to collect (an explicit checkbox); this only carries it. */
export async function pocketCloneForm(voice: VoiceEntry, fetchFn: typeof fetch = fetch): Promise<FormData> {
  const reference = await fetchReference(voice, fetchFn);
  const form = new FormData();
  form.set("voice_id", pocketVoiceId(voice));
  form.set("name", voice.label);
  form.set("source_label", referenceSource(voice).slice(0, 256));
  form.set("consent_attested", "true");
  form.set("reference", reference);
  return form;
}
