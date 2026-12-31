/**
 * Using BawtHub away from home (TASK-4777): the state behind Settings › Phone
 * app › Away from home.
 *
 * What a bot did is never taken from the bot. llm-bawt reads the Tailscale
 * container (GET /v1/admin/away-network); this adds the home address the
 * install's name points to, the setup in progress and the last phone test, and
 * watches the container while a bot-led setup is going on.
 */
import { lookup } from "node:dns/promises";
import { networkInterfaces } from "node:os";
import { AWAY_STEPS, awayStatus, type AwayCheck, type AwayNetwork, type AwayPath, type AwaySetup, type AwayShared, type AwayStep } from "@/lib/awayAccess";
import { createLlmServiceCall, defaultLlmServiceDeps, type LlmServiceReply } from "./auth/llmServiceClient";
import { isRecord } from "./systemRoutes";
import { deleteSetting, readSetting, writeSetting } from "./updates/updateDiscovery";

const SETUP_KEY = "away.setup";
/** In SETUP_KEY: the person ended a setup whose container was still there. */
const LEFT = '"left"';
const CHECK_KEY = "away.lastCheck";
const WATCH_MS = 3_000;
const SLOW_WATCH_MS = 30_000;
const SLOW_AFTER_MS = 15 * 60_000;
const WATCH_FOR_MS = 24 * 60 * 60_000;
const STATES = ["absent", "stopped", "starting", "sign_in", "running"] as const;

const call = createLlmServiceCall(
  defaultLlmServiceDeps, "/admin/away-network",
  { unreachable: "unavailable", badResponse: "bad_response", upstream503: new Set() },
  (code) => new Error(code),
  // It asks the container's own Tailscale, twice, up to 5 seconds each.
  { timeoutMs: 12_000 },
);

export interface AwayDeps {
  read: () => Promise<LlmServiceReply>;
  publish: (view: AwayShared) => Promise<unknown>;
  resolve: (host: string) => Promise<string | null>;
  origin: () => string | undefined;
  readSetting: (key: string) => Promise<string | null>;
  writeSetting: (key: string, value: string) => Promise<void>;
  deleteSetting: (key: string) => Promise<void>;
  now: () => Date;
}

/** Only a home network's own ranges, and never this container's own network. */
export function homeAddress(address: string | null, interfaces = networkInterfaces()): string | null {
  if (!address || !/^(10\.\d+|192\.168|172\.(1[6-9]|2\d|3[01]))\.\d+\.\d+$/.test(address)) return null;
  const number = (ip: string) => ip.split(".").reduce((sum, part) => sum * 256 + Number(part), 0);
  const here = Object.values(interfaces).flat().some((own) => {
    if (own?.family !== "IPv4") return false;
    const size = 2 ** (32 - Number(own.cidr?.split("/")[1] ?? 32));
    return Math.floor(number(own.address) / size) === Math.floor(number(address) / size);
  });
  return here ? null : address;
}

const defaultDeps: AwayDeps = {
  read: () => call("GET", ""),
  publish: (view) => call("POST", "/changed", { view }),
  resolve: async (host) => homeAddress(await lookup(host, { family: 4 }).then((found) => found.address, () => null)),
  origin: () => process.env.AGENT_ORIGIN,
  readSetting, writeSetting, deleteSetting,
  now: () => new Date(),
};

const strings = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

function parseStored(value: string | null): Record<string, unknown> | null {
  try {
    const stored: unknown = JSON.parse(value ?? "null");
    return isRecord(stored) ? stored : null;
  } catch {
    return null;
  }
}

function parseSetup(value: string | null): AwaySetup | null {
  const stored = parseStored(value);
  const step = AWAY_STEPS.find((name) => name === stored?.step);
  if (!stored || !step || typeof stored.askedAt !== "string" || (stored.path !== "bot" && stored.path !== "manual")) return null;
  const botId = typeof stored.botId === "string" ? stored.botId : null;
  return stored.path === "bot" && !botId ? null : { path: stored.path, botId, step, askedAt: stored.askedAt };
}

function parseCheck(value: string | null): AwayCheck | null {
  const stored = parseStored(value);
  const path = (["bot", "manual", "vpn"] as const).find((name) => name === stored?.path);
  if (!stored || !path || typeof stored.at !== "string") return null;
  return { at: stored.at, path, route: typeof stored.route === "string" ? stored.route : null };
}

/** Tailscale's own sign-in page, and nothing else. */
function signInUrl(value: unknown): string | null {
  return typeof value === "string" && /^https:\/\/login\.tailscale\.com\/[\w/.?=&%-]+$/.test(value) ? value : null;
}

export function createAwayAccess(deps: AwayDeps = defaultDeps) {
  let shown = "";
  let since = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** A setup was ended and its container may still be going away. */
  let leaving = false;

  async function readContainer() {
    try {
      const { status, body } = await deps.read();
      const state = isRecord(body) ? STATES.find((name) => name === body.state) : undefined;
      if (status !== 200 || !isRecord(body) || !state) return null;
      const network: AwayNetwork = {
        state, signInReady: signInUrl(body.sign_in_url) !== null, shared: strings(body.shared), approved: strings(body.approved),
      };
      const system = (["linux", "mac", "windows"] as const).find((name) => name === body.system) ?? "linux";
      return { system, computer: typeof body.computer === "string" ? body.computer : "", network, link: signInUrl(body.sign_in_url) };
    } catch {
      return null;
    }
  }

  async function homeRoute(): Promise<string | null> {
    try {
      const url = new URL(deps.origin() ?? "");
      const address = url.protocol === "https:" ? await deps.resolve(url.hostname) : null;
      return address && `${address}/32`;
    } catch {
      return null;
    }
  }

  async function read(): Promise<AwayShared> {
    const [container, route, stored, checked] = await Promise.all([
      readContainer(), homeRoute(), deps.readSetting(SETUP_KEY), deps.readSetting(CHECK_KEY),
    ]);
    const lastCheck = parseCheck(checked);
    let setup = parseSetup(stored);
    if (container && !setup) {
      const here = container.network.state !== "absent";
      // Started from a chat or a terminal instead of this page: its steps are still the person's to finish here.
      if (here && stored !== LEFT && lastCheck?.path !== "bot") setup = { path: "bot", botId: null, step: "prepare", askedAt: new Date(0).toISOString() };
      if (!here && stored === LEFT) await deps.deleteSetting(SETUP_KEY);
    }
    return {
      botSetup: container?.system === "linux" && route !== null, system: container?.system ?? "linux",
      // Docker Desktop answers with its own name, not the Mac's.
      computer: container && container.system !== "mac" ? container.computer : "",
      homeRoute: route, network: container?.network ?? null, setup, lastCheck,
    };
  }

  /** Ends the setup. A container still there was left on purpose, until it is gone. */
  async function leave(): Promise<AwayShared> {
    const container = await readContainer();
    if (container?.network.state === "absent") await deps.deleteSetting(SETUP_KEY);
    else await deps.writeSetting(SETUP_KEY, LEFT);
    leaving = true;
    const view = await refresh();
    if (pending(view)) void watch();
    return view;
  }

  /** Reads it all, and tells open windows when something moved. */
  async function refresh(): Promise<AwayShared> {
    const view = await read();
    const key = JSON.stringify(view);
    if (key !== shown) {
      shown = key;
      await deps.publish(view).catch(() => { shown = ""; });
    }
    return view;
  }

  /** Something a person still has to do in Tailscale, which only the container shows. */
  const pending = (view: AwayShared) =>
    view.setup?.path === "bot" || (leaving && !!view.network && view.network.state !== "absent") || (view.lastCheck?.path === "bot" && ["sign_in", "approve"].includes(awayStatus(view)));

  /** While that is so, look until it is done or nobody has opened the page for a day. */
  async function look(): Promise<void> {
    clearTimeout(timer);
    const view = await refresh().catch(() => null);
    const age = deps.now().getTime() - since;
    if ((view && !pending(view)) || age > WATCH_FOR_MS) return;
    clearTimeout(timer);
    timer = setTimeout(() => { void look(); }, age < SLOW_AFTER_MS ? WATCH_MS : SLOW_WATCH_MS);
    timer.unref?.();
  }

  function watch(): Promise<void> {
    since = deps.now().getTime();
    return look();
  }

  return {
    /** What the page shows; opening it follows a setup that is going on. */
    async open(): Promise<AwayShared> {
      const view = await read();
      if (pending(view)) void watch();
      return view;
    },
    watch,
    signInUrl: async () => (await readContainer())?.link ?? null,
    async saveSetup(next: { botId: string | null; step: AwayStep }): Promise<AwayShared> {
      const before = parseSetup(await deps.readSetting(SETUP_KEY));
      const same = before?.botId === next.botId;
      const setup: AwaySetup = {
        path: next.botId ? "bot" : "manual", ...next,
        // Asking again starts the wait again; moving on a step doesn't.
        askedAt: before && same && next.step !== AWAY_STEPS[0] ? before.askedAt : deps.now().toISOString(),
      };
      await deps.writeSetting(SETUP_KEY, JSON.stringify(setup));
      leaving = false;
      const view = await refresh();
      if (setup.path === "bot") void watch();
      return view;
    },
    cancelSetup: leave,
    /** A phone reached this server over `path`: that finishes the setup it tested. */
    async passed(path: AwayPath): Promise<AwayShared> {
      const check: AwayCheck = { at: deps.now().toISOString(), path, route: path === "vpn" ? null : await homeRoute() };
      await deps.writeSetting(CHECK_KEY, JSON.stringify(check));
      if (path !== "bot") return leave();
      await deps.deleteSetting(SETUP_KEY);
      return refresh();
    },
    stop: () => clearTimeout(timer),
  };
}

export type AwayAccess = ReturnType<typeof createAwayAccess>;

export const awayAccess = createAwayAccess();
