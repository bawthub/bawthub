export const HOME_NETWORK_SETTINGS_KEY = ["auth", "home-network-settings"] as const;

export interface HomeNetworkConfig {
  enabled: boolean;
  cidrs: string[];
  excludedUserIds: string[];
  allowedHosts: string[];
}
export interface HomeNetworkSettings {
  authority: string;
  homeNetwork: HomeNetworkConfig;
  trustedProxies: string[];
  revision: number;
  /** The device's claimed address first, then each proxy; the last is what connected. */
  request: { clientIp: string | null; hops: string[]; throughEdge: boolean };
  people: { id: string; name: string; admin: boolean }[];
}
export type HomeNetworkView = { kind: "off" | "sign-in" | "forbidden" } | { kind: "admin"; settings: HomeNetworkSettings };

const PATH = "/api/auth/home-network/settings";

export async function readHomeNetworkSettings(): Promise<HomeNetworkView> {
  const response = await fetch(PATH, { credentials: "same-origin", cache: "no-store" });
  if (response.status === 404) return { kind: "off" };
  if (response.status === 401) return { kind: "sign-in" };
  if (response.status === 403) return { kind: "forbidden" };
  if (!response.ok) throw new Error("Couldn't load home network settings.");
  return { kind: "admin", settings: await response.json() as HomeNetworkSettings };
}

export async function saveHomeNetworkSettings(homeNetwork: HomeNetworkConfig, trustedProxies: string[], expectedRevision: number): Promise<void> {
  const response = await fetch(PATH, {
    method: "PUT", credentials: "same-origin", headers: { "content-type": "application/json" },
    body: JSON.stringify({ homeNetwork, trustedProxies, expectedRevision }),
  });
  if (response.status === 409) throw new Error("Sign-in settings changed somewhere else. Discard your changes and try again.");
  if (response.status === 400) throw new Error("One of the addresses isn't valid, or covers too many devices. Use a range like 192.168.1.0/24.");
  if (!response.ok) throw new Error("Couldn't save home network settings. Try again.");
}

function ipv4(value: string): number | null {
  const parts = value.split(".");
  if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part) || Number(part) > 255)) return null;
  return parts.reduce((total, part) => total * 256 + Number(part), 0);
}

/** Whether an IPv4 address is inside any entry; other families only match exactly. */
export function covered(ip: string, entries: readonly string[]): boolean {
  const address = ipv4(ip);
  return entries.some((entry) => {
    const [base, prefix = "32"] = entry.split("/");
    if (base === ip) return true;
    const start = ipv4(base);
    if (address === null || start === null) return false;
    const size = 2 ** (32 - Number(prefix));
    return Math.floor(address / size) === Math.floor(start / size);
  });
}

function isPrivate(ip: string): boolean {
  return covered(ip, ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"]);
}

/** The usual home range around a private address; nothing for a public one. */
export function homeRange(ip: string | null): string | null {
  return ip && isPrivate(ip) ? `${ip.split(".").slice(0, 3).join(".")}.0/24` : null;
}

/**
 * This device, once every hop after it is a trusted proxy. A lone hop is no
 * evidence: it may be a proxy that doesn't say who connected.
 */
export function verifiedDevice(hops: readonly string[], trusted: readonly string[]): string | null {
  const [device, ...proxies] = hops;
  return proxies.length && proxies.every((hop) => covered(hop, trusted)) && !covered(device, trusted) ? device : null;
}

/** Private proxies on this request that aren't trusted yet. Never suggests a public address. */
export function untrustedProxies(hops: readonly string[], trusted: readonly string[]): string[] {
  return [...new Set(hops.slice(1))].filter((hop) => isPrivate(hop) && !covered(hop, trusted));
}
