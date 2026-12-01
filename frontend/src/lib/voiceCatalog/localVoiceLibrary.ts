/**
 * Local voice library (TASK-2133): reference WAVs in a folder the voice
 * backend can read (pocket.library_root), browsed one folder at a time.
 * Backend: bawthub/tts/local_library.py. Files are clone-only Pocket
 * references, so each becomes a VoiceEntry with its own download URL.
 */

import { readableStem, type VoiceEntry } from "./moshiVoiceLibrary";

export type LocalFolder = { name: string; path: string };
export type LocalFile = { name: string; path: string; size: number };
export type LocalListing = { available: boolean; path: string; folders: LocalFolder[]; files: LocalFile[] };

export const LOCAL_SOURCE_PREFIX = "local library";

export function localListingUrl(backendServerUrl: string, path: string): string {
  return `${backendServerUrl}/v1/tts/library/local?path=${encodeURIComponent(path)}`;
}

export function localFileUrl(backendServerUrl: string, path: string): string {
  return `${backendServerUrl}/v1/tts/library/local/file?path=${encodeURIComponent(path)}`;
}

export async function fetchLocalListing(
  backendServerUrl: string,
  path: string,
  fetchFn: typeof fetch = fetch,
): Promise<LocalListing> {
  const res = await fetchFn(localListingUrl(backendServerUrl, path), { cache: "no-store" });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { detail?: unknown } | null;
    throw new Error(typeof body?.detail === "string" ? body.detail : `Local library unavailable (${res.status})`);
  }
  return (await res.json()) as LocalListing;
}

/** "World of Warcraft - Spoken/Dwarf" → [{name, path}...] for a breadcrumb. */
export function breadcrumbs(path: string): LocalFolder[] {
  const parts = path.split("/").filter(Boolean);
  return parts.map((name, i) => ({ name, path: parts.slice(0, i + 1).join("/") }));
}

const ID_MAX = 64;
const HASH_LEN = 11; // 53 bits in base 36

/** cyrb53: a fast deterministic 53-bit string hash. Not cryptographic; it
 *  only has to tell library paths apart. */
function pathHash(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36).padStart(HASH_LEN, "0");
}

/** Stable Pocket-valid id for a library file: a readable folder + stem slug
 *  plus a hash of the full relative path, so distinct files never share an
 *  id however they truncate or normalise. */
export function localVoiceId(path: string): string {
  const parts = path.replace(/\.wav$/i, "").split("/").filter(Boolean);
  const slug = parts.slice(-2).join("_").toLowerCase().replace(/[^a-z0-9_-]+/g, "_");
  const room = ID_MAX - "local_".length - 1 - HASH_LEN;
  // Hash the exact relative path, extension and case included: male.wav and
  // male.WAV are distinct files.
  return `local_${slug.slice(0, room)}_${pathHash(path.split("/").filter(Boolean).join("/"))}`;
}

export function localVoiceEntry(backendServerUrl: string, file: LocalFile): VoiceEntry {
  const parts = file.path.split("/");
  const stem = file.name.replace(/\.wav$/i, "");
  return {
    path: file.path,
    id: localVoiceId(file.path),
    label: readableStem(stem) || stem,
    category: "local",
    group: parts.length > 1 ? parts[parts.length - 2] : "",
    moshiReady: false,
    referenceUrl: localFileUrl(backendServerUrl, file.path),
    sourceLabel: `${LOCAL_SOURCE_PREFIX} ${file.path}`,
  };
}
