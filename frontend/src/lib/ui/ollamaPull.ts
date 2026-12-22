// Naming and offering an Ollama library download (TASK-3715). The downloads
// themselves run on the server; see ollamaPullsLive.ts.

const NAME = /^[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)?(?::[A-Za-z0-9][A-Za-z0-9._-]*)?$/;
const LIBRARY_URL = /^(?:https?:\/\/)?(?:www\.)?ollama\.com\/(?:library\/)?([^?#\s]+)$/i;

/** The pullable model name in a search box (a name or an ollama.com URL), else null. */
export function ollamaLibraryName(text: string): string | null {
  let value = text.trim();
  const url = LIBRARY_URL.exec(value);
  if (url) value = url[1].replace(/\/+$/, "");
  return value.length <= 200 && NAME.test(value) ? value : null;
}

/** Ollama lists an untagged pull as `name:latest`. */
export function sameOllamaModel(a: string, b: string): boolean {
  const tagged = (value: string) => (value.includes(":") ? value : `${value}:latest`);
  return tagged(a) === tagged(b);
}

/** The name to offer for download, or null when the search already names a pulled model
 * or the name whose download just failed (the error stands in for the offer). */
export function ollamaPullOffer(query: string, pulled: readonly string[], failed?: string | null): string | null {
  const name = ollamaLibraryName(query);
  if (!name || pulled.some((id) => sameOllamaModel(id, name))) return null;
  if (failed && sameOllamaModel(failed, name)) return null;
  return name;
}

/** Upstream catalog URL; Ollama lists the selected access's own server. */
export function upstreamUrl(provider: string, accessKey: string): string {
  const access = provider === "ollama" && accessKey ? `&access=${encodeURIComponent(accessKey)}` : "";
  return `/api/chat/proxy/v1/models/upstream?provider=${encodeURIComponent(provider)}${access}`;
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`;
  return `${Math.max(0, Math.round(bytes / 1e3))} KB`;
}
