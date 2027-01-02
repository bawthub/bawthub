import { create } from "zustand";
import { ApiError, requestJson } from "@/lib/apiClient";
import { onAppEvent } from "@/lib/appEvents";
import { onAppResync } from "@/lib/appResync";
import { readDevicePreference, writeDevicePreference } from "@/lib/devicePreference";
import { inNativeShell, shellHas, shellInfo } from "@/lib/nativeShell";
import { notify } from "@/lib/notifications/notify";
import { OUTSIDE_AI_API, parseOutsideAi, type OutsideAiCompany } from "@/lib/outsideAi";
import { DEVICE_PREF_KEYS } from "@/lib/prefKeys";

/**
 * TASK-4766: in the iPhone app, nothing a person types, says or shares goes out
 * before they allow the outside companies their server uses (Apple asks for it).
 * `mayRequest` (every request) and `outsideAiAllowed` (buttons that open a socket) read the list again right
 * before: a page whose stream is gone doesn't hear of a new company. The message box asks first, so its text stays.
 * The app's own calls check the same choice (AssistCall.swift). A browser
 * and an app without the "outsideAi" capability never ask.
 */
interface OutsideAiState {
  /** This app asks. Null while that or the list isn't known to be current; false in an app that doesn't ask, or on an older server without a list. */
  applies: boolean | null;
  /** Null until it has been read. */
  companies: OutsideAiCompany[] | null;
  /** The companies the person allowed on this phone, by id. */
  allowed: string[];
  /** The question is on screen. */
  asking: boolean;
}

function savedIds(): string[] {
  try {
    const ids: unknown = JSON.parse(readDevicePreference(DEVICE_PREF_KEYS.outsideAi) ?? "[]");
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

export const useOutsideAi = create<OutsideAiState>(() => ({ applies: null, companies: null, allowed: savedIds(), asking: false }));

const allAllowed = ({ applies, companies, allowed }: OutsideAiState) =>
  applies === false || (applies === true && (companies?.every(({ id }) => allowed.includes(id)) ?? false));

/** Nothing needs asking now. For what speaks by itself, which waits instead of asking. */
export const useOutsideAiOpen = () => useOutsideAi((s) => !inNativeShell() || allAllowed(s));

/** Those waiting for the answer. */
let waiting: Array<(yes: boolean) => void> = [];

/** The person's answer. Yes covers exactly the companies shown: if one was just added, the question stays up. */
export function answerOutsideAi(yes: boolean, shown: OutsideAiCompany[] = []): void {
  if (yes) save(shown.map(({ id }) => id));
  if (yes && !allAllowed(useOutsideAi.getState())) {
    // The list may have changed while the connection was down: the answer counts once it is read.
    if (useOutsideAi.getState().applies === null) void readForApp().catch(sayUnread);
    return;
  }
  finish(yes);
}

function finish(yes: boolean): void {
  const asked = waiting;
  waiting = [];
  useOutsideAi.setState({ asking: false });
  for (const answer of asked) answer(yes);
}

function save(ids: string[]): void {
  writeDevicePreference(DEVICE_PREF_KEYS.outsideAi, ids.length ? JSON.stringify(ids) : null);
  useOutsideAi.setState({ allowed: ids });
}

/** Settings › Phone app: the next message or call asks again. */
export const stopAllowingOutsideAi = () => save([]);

function setCompanies(companies: OutsideAiCompany[]): void {
  useOutsideAi.setState({ applies: true, companies });
  letGo();
}

/** Those waiting go on if nothing needs asking any more, such as when the company that did is gone. */
function letGo(): void {
  if (waiting.length && allAllowed(useOutsideAi.getState())) finish(true);
}

const sayUnread = () => void notify.error("Nothing was sent: BawtHub couldn't check which outside AI services your server uses. Try again.", { dedupeKey: "outside-ai-unread" });

let reading: Promise<void> | null = null;
/** Goes up when a list arrives or the known one stops counting: an answer asked for before that is old. */
let changes = 0;
const read = () => reading ??= readList().finally(() => { reading = null; });

async function readList(): Promise<void> {
  do {
    const before = changes;
    let companies: OutsideAiCompany[] | null = null;
    try {
      companies = parseOutsideAi(await requestJson<unknown>(OUTSIDE_AI_API, {}, "Couldn't read this server's outside AI services"));
      if (!companies) throw new Error("malformed list");
    } catch (err) {
      // An older server has no list and no way to name anyone: it works as it did.
      if (!(err instanceof ApiError && err.status === 404)) throw err;
    }
    if (changes !== before) continue;
    if (companies) setCompanies(companies);
    else {
      useOutsideAi.setState({ applies: false, companies: null });
      letGo();
    }
  } while (useOutsideAi.getState().applies === null);
}

async function readForApp(): Promise<void> {
  await shellInfo();
  if (shellHas("outsideAi")) await read();
  else useOutsideAi.setState({ applies: false });
}

/** True once nothing needs asking or the person allowed it. Reads the list first, asks if it has to. */
export async function askOutsideAi(): Promise<boolean> {
  if (!inNativeShell()) return true;
  try {
    await readForApp();
  } catch {
    sayUnread();
    return false;
  }
  if (allAllowed(useOutsideAi.getState())) return true;
  return new Promise((answer) => {
    waiting.push(answer);
    useOutsideAi.setState({ asking: true });
  });
}

/**
 * For what speaks by itself, right before it connects: reads the list again but
 * never puts up the question. False if something isn't allowed or the list can't be read.
 */
export async function outsideAiOpenNow(): Promise<boolean> {
  try {
    await readForApp();
  } catch {
    return false;
  }
  return allAllowed(useOutsideAi.getState());
}

let presses = 0;

/**
 * For a button that sends or records: true to go on now. False in an app that
 * asks: `goOn` runs once the list was read and everything on it is allowed, and
 * nothing has changed if not. Pressed again meanwhile, only the last press counts.
 */
export function outsideAiAllowed(goOn: () => void): boolean {
  if (!inNativeShell() || (useOutsideAi.getState().applies === false && !shellHas("outsideAi"))) return true;
  const press = ++presses;
  void askOutsideAi().then((yes) => { if (yes && press === presses) goOn(); });
  return false;
}

/** Requests that carry what someone wrote, said or shared, or have the server's AI read their chats. */
const SENDS = new RegExp(`^(?:/api)?/(?:${[
  "chat", "chat/steer", "chat/uploads", "chat/delivery/send-now", "chat/profile-summary/regenerate", "chat/questions/.+",
  "chat/proxy/v1/(?:llm/complete|inter-bot-deliveries|bots/prompt/write|setup/first-bot|history/summarize.*|jobs/[^/]+/trigger)",
  "uploads", "media/(?:generations|prompts)(?:/.*)?", "tasks/(?:tasks|projects)(?:/.*)?", "v1/tts/preview",
].join("|")})$`);

/** For every request the page makes (installGlobalFetchNotifier): false if the person doesn't allow it. */
export async function mayRequest(method: string, path: string | null): Promise<boolean> {
  if (!path || !["POST", "PUT", "PATCH"].includes(method) || !SENDS.test(path)) return true;
  return askOutsideAi();
}

export const OUTSIDE_AI_REFUSED = "Not sent. Your server uses outside AI services you haven't allowed on this iPhone.";

/** Reads the list when the page loads and keeps it current. Returns the disconnect. */
export function connectOutsideAi(): () => void {
  if (!inNativeShell()) return () => {};
  const readQuietly = () => void readForApp().catch(() => {});
  readQuietly();
  const offs = [
    // A change may have been missed: what was known stops counting at once, and until a read succeeds nothing goes out.
    onAppResync(() => {
      if (shellHas("outsideAi")) {
        changes += 1;
        useOutsideAi.setState({ applies: null });
      }
      readQuietly();
    }),
    onAppEvent("app:outside-ai-changed", (event) => {
      const companies = parseOutsideAi(event);
      if (!companies) return;
      if (!shellHas("outsideAi")) return;
      changes += 1;
      setCompanies(companies);
    }),
  ];
  return () => { for (const off of offs) off(); };
}
