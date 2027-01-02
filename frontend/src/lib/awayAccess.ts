/**
 * TASK-4777: using BawtHub away from home, through a VPN to it. BawtHub's
 * /api/system/away reads and changes this; every change reaches open windows as
 * an `away_network_changed` event carrying the shared part (never the sign-in link).
 */

/** The Tailscale container `bh away` runs, read from the container itself. */
export interface AwayNetwork {
  state: "absent" | "stopped" | "starting" | "sign_in" | "running";
  /** A sign-in link is waiting; only an admin can open it. */
  signInReady: boolean;
  /** The addresses it offers, and those of them the person approved. */
  shared: string[];
  approved: string[];
}

/** Whose steps a setup follows: a bot's, the person's own, or a VPN they already have. */
export type AwayPath = "bot" | "manual" | "vpn";
export const AWAY_STEPS = ["prepare", "share", "approve", "phone", "check"] as const;
export type AwayStep = typeof AWAY_STEPS[number];

export interface AwaySetup {
  path: Exclude<AwayPath, "vpn">;
  /** The bot asked to do it; null when the person does it, or when `bh away` was run without this page. */
  botId: string | null;
  /** Where the person says they are. What a bot did is read, not said. */
  step: AwayStep;
  askedAt: string;
}

/** The last time a phone reached BawtHub with Wi-Fi off. */
export interface AwayCheck {
  at: string;
  path: AwayPath;
  /** The home address then; a Tailscale approval covers only that one. */
  route: string | null;
}

export interface AwayShared {
  /** A bot can run Tailscale here. */
  botSetup: boolean;
  system: "linux" | "mac" | "windows";
  /** This computer's name, or "". */
  computer: string;
  /** The one address BawtHub's name points to, such as 192.168.1.20/32; null when it isn't a home address. */
  homeRoute: string | null;
  /** Null when it couldn't be read. */
  network: AwayNetwork | null;
  setup: AwaySetup | null;
  lastCheck: AwayCheck | null;
}

export interface AwayView extends AwayShared {
  /** May start, follow and end a setup. */
  canManage: boolean;
  /** May also open the sign-in page, which a bot-led setup needs. */
  canSignIn: boolean;
}

export const AWAY_API = "/api/system/away";
export const AWAY_ANCHOR = "away-from-home";
export const AWAY_GUIDE = "https://github.com/bawthub/bawthub/blob/main/docs/USER_GUIDE.md#away-from-home";
export const AWAY_PAGE = `/settings/phone-app#${AWAY_ANCHOR}`;

export function parseAwayShared(raw: unknown): AwayShared | null {
  const value = raw as Partial<AwayShared> | null;
  if (!value || typeof value !== "object" || typeof value.botSetup !== "boolean" || typeof value.computer !== "string") return null;
  return {
    botSetup: value.botSetup, system: value.system ?? "linux", computer: value.computer, homeRoute: value.homeRoute ?? null,
    network: value.network ?? null, setup: value.setup ?? null, lastCheck: value.lastCheck ?? null,
  };
}

/** Where things stand, from what was read rather than what anyone said. */
export type AwayStatus = "off" | "starting" | "sign_in" | "approve" | "phone" | "check" | "prepare" | "share" | "works" | "changed" | "broken";

export function awayStatus(view: AwayShared): AwayStatus {
  const { setup, lastCheck, network, homeRoute } = view;
  if (setup?.path === "manual") return setup.step;
  const approved = !!network && !!homeRoute && network.approved.includes(homeRoute);
  if (setup) {
    if (!network || network.state === "absent" || network.state === "stopped" || network.state === "starting") return "starting";
    if (network.state === "sign_in") return network.signInReady ? "sign_in" : "starting";
    // The name moved to another address: the bot has to share that one first.
    if (homeRoute && !network.shared.includes(homeRoute)) return "starting";
    if (!approved) return "approve";
    return setup.step === "check" ? "check" : "phone";
  }
  if (!lastCheck) return "off";
  // A VPN of their own usually reaches the whole home, so a new address is no news.
  if (lastCheck.path === "vpn") return "works";
  if (homeRoute && lastCheck.route && homeRoute !== lastCheck.route) return "changed";
  if (lastCheck.path === "manual" || !network) return "works";
  // Someone turned it off with `bh away stop`.
  if (network.state === "absent") return "off";
  if (network.state === "sign_in") return "sign_in";
  if (network.state === "stopped") return "broken";
  if (network.state === "running" && !approved) return "approve";
  return "works";
}

/** The one command of a setup by hand: it offers `route` and nothing else. */
export function shareCommand(system: AwayShared["system"], route: string): string {
  const tailscale = { linux: "sudo tailscale", windows: "tailscale", mac: "/Applications/Tailscale.app/Contents/MacOS/Tailscale" }[system];
  return `${tailscale} set --advertise-routes=${route}`;
}
