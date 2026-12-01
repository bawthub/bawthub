// Derive dashboard-icons candidate slugs from a Docker image name.
//
// Strategy: parse `image` into a base slug, then produce an ordered list of
// candidate slugs to try (primary first, heuristic fallbacks after). The
// caller (iconFetcher) walks the list and stops on the first slug whose CDN
// URL returns a real PNG.
//
// Best-effort by design: if nothing matches the caller falls back to the
// generic <Server /> render-time placeholder.

const ALIASES: Record<string, string> = {
  // Explicit slug overrides for images that don't match dashboard-icons'
  // canonical name. Order doesn't matter; lookups are direct.
  homeassistant: "home-assistant",
  "ha-mcp": "home-assistant",
  "pms-docker": "plex",
  adguardhome: "adguard-home",
  pgvector: "postgres",
  "timescaledb-ha": "timescaledb",
  "arch-qbittorrentvpn": "qbittorrent",
  "arch-qbittorrent": "qbittorrent",
  "arch-radarr": "radarr",
  "arch-sonarr": "sonarr",
  "arch-lidarr": "lidarr",
  "arch-readarr": "readarr",
  "arch-prowlarr": "prowlarr",
  "arch-bazarr": "bazarr",
  "arch-jackett": "jackett",
  "arch-sabnzbd": "sabnzbd",
  "arch-nzbget": "nzbget",
  "arch-delugevpn": "deluge",
  "arch-deluge": "deluge",
  "arch-rtorrentvpn": "rtorrent",
  "arch-jellyfin": "jellyfin",
  "arch-emby": "emby",
  "arch-plex": "plex",
  "arch-krusader": "krusader",
};

const CDN_BASE = "https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons";

// dashboard-icons stores assets in /png and /webp (and /svg). Some icons
// are missing from one variant but present in another, so the fetcher
// walks this list per-slug. PNG first because the upload pipeline handles
// it natively; WebP is sharp-decodable too.
export const CDN_FORMATS: ReadonlyArray<{ ext: "png" | "webp"; mime: string }> = [
  { ext: "png", mime: "image/png" },
  { ext: "webp", mime: "image/webp" },
];

/**
 * Normalize a Docker image reference into a base slug. Returns null when
 * the input is empty, looks like a bare sha256 digest reference, or
 * normalizes to something too short to be useful.
 */
export function imageToIconSlug(image: string | null | undefined): string | null {
  if (!image) return null;

  // 1. Reject bare digest references (e.g. `sha256:abc123...`).
  //    These have no semantic name to slug from.
  if (/^sha256:/i.test(image.trim())) return null;

  // 2. Drop digest suffix (`@sha256:…`).
  let s = image.split("@", 1)[0];

  // 3. Drop registry + namespace by taking the last path segment.
  const slash = s.lastIndexOf("/");
  if (slash >= 0) s = s.slice(slash + 1);

  // 4. Drop trailing `:tag`. Any `:port` on the registry was discarded above.
  const colon = s.lastIndexOf(":");
  if (colon >= 0) s = s.slice(0, colon);

  // 5. Normalize.
  s = s
    .toLowerCase()
    .replace(/_/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");

  if (s.length < 2) return null;

  return ALIASES[s] ?? s;
}

/**
 * Produce an ordered list of slug candidates worth trying on the CDN.
 * Starts with the canonical resolved slug, then adds heuristic fallbacks
 * for common naming patterns (binhex `arch-` prefix, `-vpn` / `-server`
 * suffixes). Empty list when no slug can be derived.
 *
 * De-duped and order-preserving.
 */
export function imageToIconSlugCandidates(
  image: string | null | undefined,
): string[] {
  const primary = imageToIconSlug(image);
  if (!primary) return [];

  const seen = new Set<string>();
  const out: string[] = [];
  const push = (s: string | null | undefined) => {
    if (!s || s.length < 2) return;
    if (seen.has(s)) return;
    seen.add(s);
    out.push(s);
  };

  push(primary);

  // Strip common vendor / build prefixes.
  const stripPrefixes = ["arch-", "alpine-", "ubuntu-", "debian-"];
  for (const p of stripPrefixes) {
    if (primary.startsWith(p)) push(primary.slice(p.length));
  }

  // Strip common suffixes that often mark a variant rather than a different app.
  const stripSuffixes = ["-vpn", "-server", "-docker", "-arm", "-arm64", "-amd64"];
  for (const sfx of stripSuffixes) {
    if (primary.endsWith(sfx) && primary.length > sfx.length + 1) {
      push(primary.slice(0, -sfx.length));
    }
  }

  // Combined: arch-foo-vpn → foo
  if (primary.startsWith("arch-") && primary.endsWith("-vpn")) {
    const middle = primary.slice("arch-".length, -"-vpn".length);
    push(middle);
  }

  return out;
}

/** Build a CDN URL for a given slug + format. */
export function slugToCdnUrl(slug: string, ext: "png" | "webp" = "png"): string {
  return `${CDN_BASE}/${ext}/${slug}.${ext}`;
}
