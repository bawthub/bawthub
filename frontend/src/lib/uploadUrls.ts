/**
 * Single source of truth for turning llm-bawt MediaStore URLs into the
 * browser-facing BawtHub proxy path (`/api/chat/uploads/...`, TASK-227).
 *
 * Handled shapes:
 * - `/v1/uploads/{id}[/variant]`               (llm-bawt API responses)
 * - `http://app:8642/v1/uploads/...`            (internal URLs bots receive)
 * - `https://<sibling host>/api/chat/uploads/…` (public links bots paste back)
 *
 * Absolute first-party links become origin-relative so they load from
 * whichever BawtHub host the user is on. Otherwise a dev page hotlinks the
 * auth-gated prod host, and the image gets a login redirect
 * instead of bytes. Foreign hosts are left untouched.
 */
import { isSiblingHost } from "./siblingOrigin";

const UPSTREAM_PREFIX = "/v1/uploads/";
const PROXY_PREFIX = "/api/chat/uploads/";
const INTERNAL_LLM_HOSTS = new Set(["app:8642", "localhost:8642", "127.0.0.1:8642"]);

const AUDIO_NAME_RE = /^#[^/]*\.(?:wav|mp3|m4a|aac|ogg|opus|flac)$/i;

/** App path of a link to an uploaded sound, or null. An upload address carries
 *  no type, so the link names the file in its fragment (`…/<id>#speech.wav`). */
export function audioUploadPath(href: string): string | null {
  const path = proxifyUploadUrl(href);
  const hash = path.indexOf("#");
  if (!path.startsWith(PROXY_PREFIX) || hash < 0 || !AUDIO_NAME_RE.test(path.slice(hash))) return null;
  return path.slice(0, hash);
}

function isFirstPartyHost(hostname: string): boolean {
  return typeof window !== "undefined" && isSiblingHost(hostname, window.location.hostname);
}

export function proxifyUploadUrl(url: string): string {
  if (typeof url !== "string") return url;
  if (url.startsWith(UPSTREAM_PREFIX)) return PROXY_PREFIX + url.slice(UPSTREAM_PREFIX.length);
  if (!/^https?:\/\//i.test(url)) return url;

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  const rest = parsed.search + parsed.hash;
  if (INTERNAL_LLM_HOSTS.has(parsed.host) && parsed.pathname.startsWith(UPSTREAM_PREFIX)) {
    return PROXY_PREFIX + parsed.pathname.slice(UPSTREAM_PREFIX.length) + rest;
  }
  if (isFirstPartyHost(parsed.hostname) && parsed.pathname.startsWith(PROXY_PREFIX)) {
    return parsed.pathname + rest;
  }
  return url;
}
