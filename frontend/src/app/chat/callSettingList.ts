/**
 * TASK-4515: every setting a bot can read and change by voice during a call.
 *
 * One entry per setting: its name for the bot, its label (the call menu uses the
 * same one), what it accepts, and how this device reads and writes it. A new
 * entry works by voice at once: the server passes names and values through and
 * knows none of them. Sign-in, approvals, credentials and anything that deletes
 * data don't belong here.
 */
import { hasCapability, shellInfo } from "@/lib/nativeShell";
import type { Speaker } from "@/lib/wire/voice";
import { audioDeviceView, type DeviceKind, pickAudioDevice } from "../audioDeviceView";
import { canChooseMic, canChooseSpeaker, listAudioDevices, useAudioDeviceChoice } from "../audioDevices";
import { useOpenMic } from "../micSignal";
import { pickCallRoute, useCallRoute } from "../nativeShell/callRoute";
import { chimesEnabled, setChimesEnabled } from "../nativeShell/earcons";
import { phoneMicOn, savePhoneMic } from "../nativeShell/handsFree";
import { MAX_KEYWORD_CHARS, usableKeyword } from "../spokenKeyword";
import { QUIET_CHECK_CHOICES, REVIEW_SECONDS_CHOICES, useVoiceCallControls, type VoiceCallControls } from "../voiceCallControls";
import { defaultSpeedLabel } from "@/lib/ui/SpeedRange";
import { savedSpeedChoices } from "./voice/VoiceRowForms";

export type SettingValue = string | number | boolean;

export interface SettingOption {
  value: SettingValue;
  label: string;
  /** Other words for it. */
  also?: string[];
}

/** What only a mounted component can reach: account settings and saved bot or voice settings. */
export interface CallSettingContext {
  call: () => VoiceCallControls;
  saveVolume: (volume: number) => void;
  workingTone: () => boolean;
  saveWorkingTone: (on: boolean) => void;
  /** Whether the user starred this voice (`provider:id`). */
  isStarred: (key: string) => boolean;
  /** The speed a bot with none of its own gets with a voice, by its Moshi recording if it has one; null when it can't be read. */
  ownSpeed: (moshiPath: string | undefined) => Promise<number | null>;
  /** Voices the user's other bots speak with. */
  takenVoices: () => ReadonlySet<string>;
  /** The bot's thinking level, or why it can't be changed. */
  effort: (bot: string) => Promise<{ level: string; options: SettingOption[]; save: (level: string) => Promise<unknown> } | string>;
}

/** A setting as it stands on this device now. */
interface Live {
  value: SettingValue | null;
  /** What it accepts. Without these it takes a number in `range`, or words. */
  options?: SettingOption[];
  /** Options from least to most, so "up" and "down" work; those with no place in that order are left out. */
  steps?: SettingValue[];
  /** Where "up" and "down" start, when `value` has no place of its own in `steps`. */
  stepFrom?: SettingValue;
  range?: { min: number; max: number; step: number };
  /** May give a note on what came of it. */
  write: (value: SettingValue) => unknown;
  /** What "next" moves to. */
  next?: () => SettingValue | null;
  note?: string;
}

export interface CallSetting {
  name: string;
  label: string;
  /** Other names for it. */
  also?: string[];
  /** Read it here and now; a string says why this device can't change it. */
  live: (ctx: CallSettingContext) => Live | string | Promise<Live | string>;
}

const store = () => useVoiceCallControls.getState();
const seconds = (s: number) => (s < 60 ? `${s} second${s === 1 ? "" : "s"}` : `${s / 60} minute${s === 60 ? "" : "s"}`);

export const REVIEW_OPTIONS = REVIEW_SECONDS_CHOICES.map((value) => ({ value, label: value === 0 ? "Off" : seconds(value) }));
export const QUIET_CHECK_OPTIONS = QUIET_CHECK_CHOICES.map((value) => ({ value, label: value === 0 ? "Off" : `After ${seconds(value)}` }));
export const speedOptions = (choices: readonly number[]) => choices.map((value) => ({ value, label: value === 1 ? "Normal" : `${value}×` }));
/** TASK-4523: a bot's own speed, or the default it goes back to (`own`, null while unknown): its voice's, else the site's. `set` is the one it has. */
export const botSpeedOptions = (own: number | null, set: number | null): SettingOption[] => [
  { value: "", label: defaultSpeedLabel(own), also: ["default", "voice default", "back to default"] },
  ...speedOptions(savedSpeedChoices(own ?? 1, ...(set === null ? [] : [set]))),
];
/** TASK-4742: the bot saying a short version of what it writes, OpenAI's separate voice doing that, or the bot reading it all out. */
export const speakerOptions = (bot: string): SettingOption[] => [
  { value: "narrator", label: "Narrator", also: ["short", "on"] },
  { value: "openai", label: "OpenAI Narrator", also: ["openai"] },
  { value: "bot", label: `${bot}'s own voice`, also: ["your own voice", "native", "normal", "bot", "full", "off"] },
];
/** Shorter than the tool waits for an answer (`ANSWER_SECONDS` in llm-bawt). */
const SPEAKER_MS = 8_000;

/** A change that was asked for and may or may not have happened. */
class Unconfirmed extends Error {}

/** Change who speaks. The bot must never say it happened while another voice still talks, or
 *  that it didn't when only saving it is slow (TASK-4918). */
async function changeSpeaker(ctx: CallSettingContext, speaker: Speaker): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), SPEAKER_MS);
  });
  const saved = await Promise.race([ctx.call().setSpeaker(speaker), late]).finally(() => clearTimeout(timer));
  if (saved === "late" && store().speaker !== speaker) throw new Unconfirmed("I asked to switch voices, but I can't confirm the change yet.");
  const when = speaker === "openai" ? "It takes over once this reply is over; until then the user hears the old voice."
    : speaker === "bot" ? "Narrator is off for this call." : "Narrator is on for this call.";
  if (saved === "late") return `${when} I can't confirm yet whether that's saved for later calls.`;
  return `${when} ${saved ? "Saved: your next calls start this way too." : "It couldn't be saved, so it is for this call only."}`;
}
const SWITCH: SettingOption[] = [{ value: true, label: "On", also: ["true", "yes"] }, { value: false, label: "Off", also: ["false", "no"] }];

const onOff = (value: boolean, write: (on: boolean) => void, note?: string): Live =>
  ({ value, options: SWITCH, write: (v) => write(v === true), note });
const ordered = (value: SettingValue, options: SettingOption[], write: (v: never) => unknown, note?: string): Live =>
  ({ value, options, steps: options.map((o) => o.value), write: write as Live["write"], note });

/**
 * The voice after the one in use: among starred voices, else those like it, else
 * all. One no other bot speaks with comes first (TASK-4523); a shared one only
 * when every voice is taken.
 */
function voiceAfter(call: VoiceCallControls, { isStarred, takenVoices }: CallSettingContext): string | null {
  const now = call.voices.find((v) => v.id === call.voiceId);
  const pools = [
    call.voices.filter((v) => isStarred(`${v.provider}:${v.id}`)),
    now ? call.voices.filter((v) => v.provider === now.provider && v.locale === now.locale) : [],
    call.voices,
  ];
  // Two entries on one recording sound the same.
  const sound = (v: VoiceCallControls["voices"][number]) => v.moshiPath ?? v.id;
  const taken = takenVoices();
  const heard = new Set(call.voices.filter((v) => v.id === call.voiceId || taken.has(v.id)).map(sound));
  for (const p of pools) {
    const from = p.findIndex((v) => v.id === call.voiceId) + 1;
    const free = [...p.slice(from), ...p.slice(0, from)].find((v) => !heard.has(sound(v)));
    if (free) return free.id;
  }
  const pool = pools.find((p) => p.some((v) => v.id !== call.voiceId));
  return pool ? pool[(pool.findIndex((v) => v.id === call.voiceId) + 1) % pool.length].id : null;
}

async function device(kind: DeviceKind): Promise<Live> {
  const list = await listAudioDevices();
  const view = audioDeviceView(list, useAudioDeviceChoice.getState(), useOpenMic.getState(), { mic: canChooseMic(), speaker: canChooseSpeaker() })[kind];
  return {
    value: view.onSystem ? "" : view.picked?.id ?? "",
    options: [{ value: "", label: "System default", also: ["default"] }, ...view.devices.map((d) => ({ value: d.id, label: d.label }))],
    write: (id) => pickAudioDevice(kind, view.devices.find((d) => d.id === id) ?? null),
  };
}

export const CALL_SETTINGS: readonly CallSetting[] = [
  {
    name: "volume",
    label: "Volume",
    live: (ctx) => ({
      value: Math.round(store().volume * 100),
      range: { min: 25, max: 150, step: 20 },
      write: (percent) => {
        // The account keeps it. The call takes it now, also in a window that got its volume from another one.
        ctx.saveVolume(Number(percent) / 100);
        store().setVolume(Number(percent) / 100);
      },
      note: "Percent of your voice's normal loudness, on all the user's devices. The phone's own volume is separate.",
    }),
  },
  {
    name: "voice",
    label: "Voice",
    live: (ctx) => {
      const call = ctx.call();
      if (!call.voices.length) return "The list of voices hasn't loaded.";
      return {
        value: call.voiceId,
        options: call.voices.map((v) => ({ value: v.id, label: v.name, also: [v.name.split(" · ")[0]] })),
        write: (id) => ctx.call().setVoice(String(id)),
        next: () => voiceAfter(ctx.call(), ctx),
        note: "Your voice in calls and in chat.",
      };
    },
  },
  {
    name: "voice_mode",
    label: "Who speaks",
    also: ["narrator", "speaker"],
    live: (ctx) => ({
      value: store().speaker ?? "bot",
      options: speakerOptions(ctx.call().botLabel),
      write: (speaker) => changeSpeaker(ctx, speaker as Speaker),
    }),
  },
  {
    name: "speech_speed",
    label: "Speech speed",
    also: ["speed"],
    live: async (ctx) => {
      const call = ctx.call();
      const voice = call.voices.find((v) => v.id === call.voiceId);
      if (!voice?.speed) return "The voice in use has no speed setting.";
      const own = await ctx.ownSpeed(voice.moshiPath);
      const options = botSpeedOptions(own, call.speed);
      return {
        value: call.speed ?? "",
        options,
        steps: options.slice(1).map((o) => o.value),
        stepFrom: call.speed ?? own ?? 1,
        write: (v) => ctx.call().setSpeed(v === "" ? null : Number(v)),
        note: "Only yours: another bot with this voice keeps its speed. Applies from your next reply.",
      };
    },
  },
  {
    name: "call_sounds",
    label: "Call sounds",
    live: () => onOff(chimesEnabled(), setChimesEnabled, "Every tone: connect, end, failure and the working tone."),
  },
  {
    name: "working_tone",
    label: "Working tone",
    also: ["chime", "chimes"],
    live: (ctx) => onOff(ctx.workingTone(), ctx.saveWorkingTone,
      `The chime while you work on an answer.${chimesEnabled() ? "" : " Silent anyway while call_sounds is off."}`),
  },
  {
    name: "review_seconds",
    label: "Review before sending",
    live: () => ordered(store().reviewSeconds, REVIEW_OPTIONS, store().setReviewSeconds,
      store().sendOnKeyword ? "Has no effect while send_on_keyword is on." : undefined),
  },
  {
    name: "send_on_keyword",
    label: "Send when I say a keyword",
    live: () => onOff(store().sendOnKeyword, store().setSendOnKeyword, `While on, a pause never sends; only saying “${store().sendKeyword}” does.`),
  },
  {
    name: "send_keyword",
    label: "Keyword",
    live: () => ({
      value: store().sendKeyword,
      write: (words) => store().setSendKeyword(String(words)),
      note: store().sendOnKeyword ? undefined : "Used in calls only while send_on_keyword is on.",
    }),
  },
  {
    name: "quiet_check_seconds",
    label: "Check in when quiet",
    live: () => ordered(store().quietCheckSeconds, QUIET_CHECK_OPTIONS, store().setQuietCheckSeconds),
  },
  {
    name: "only_my_voice",
    label: "Only my voice",
    live: () => onOff(store().voiceFilter, store().setVoiceFilter, "Turning it off also forgets the user's voice, so it relearns it."),
  },
  {
    name: "microphone",
    label: "Microphone",
    live: () => (canChooseMic() ? device("mic") : "The phone picks the microphone; it goes with sound_output."),
  },
  {
    name: "sound_output",
    label: "Sound output",
    live: () => {
      const { current, available } = useCallRoute.getState();
      if (available.length) {
        return {
          value: current?.id ?? null,
          options: available.map((r) => ({ value: r.id, label: r.name, also: r.type === "speaker" ? ["speaker", "phone speaker"] : [r.type] })),
          write: (id) => {
            const route = available.find((r) => r.id === id);
            if (route) pickCallRoute(route);
          },
        };
      }
      return canChooseSpeaker() ? device("speaker") : "This device doesn't let the app choose where sound plays.";
    },
  },
  {
    name: "call_type",
    label: "Call type",
    live: async () => {
      const info = await shellInfo();
      if (!hasCapability(info, "handsFree") || hasCapability(info, "systemCall")) return "This device has only one kind of call.";
      return {
        value: phoneMicOn(info),
        options: [{ value: false, label: "Phone call" }, { value: true, label: "Hands-free" }],
        write: (on) => savePhoneMic(on === true),
        note: "Applies from the next call.",
      };
    },
  },
  {
    name: "effort",
    label: "Effort",
    live: async (ctx) => {
      const effort = await ctx.effort(ctx.call().callBot ?? "");
      if (typeof effort === "string") return effort;
      return {
        value: effort.level,
        options: effort.options,
        // "Default" is the model's own choice, neither more nor less.
        steps: effort.options.map((o) => o.value).filter((v) => v !== ""),
        write: (level) => effort.save(String(level)),
        note: "How much you think before answering. Applies from the next message.",
      };
    },
  },
];

/** By its name, its label or another word for it. */
function settingNamed(name: string): CallSetting | undefined {
  const want = plain(name);
  return CALL_SETTINGS.find((s) => [s.name, s.label, ...(s.also ?? [])].some((word) => plain(word) === want));
}

/** The menu row's label. */
export function settingLabel(name: string): string {
  return settingNamed(name)?.label ?? name;
}

export type CallSettingAnswer =
  | { settings: { setting: string; label: string; value?: string; unavailable?: string }[] }
  | { setting: string; label: string; value: string; was?: string; changed: boolean; choices?: string[]; more_choices?: number; note?: string }
  | { error: string };

/** Enough names to choose from without filling the bot's turn. */
const MAX_CHOICES = 60;
/** How long the device may take to show a change. */
const SETTLE_MS = 3000;

/** Case, punctuation and a unit's sign don't matter. */
const plain = (text: string) => text.toLowerCase().replace(/(\d)\s*(?:[x×%]|percent)/g, "$1").replace(/[^\p{L}\p{N}.]+/gu, " ").trim();

function shown(live: Live, value: SettingValue | null): string {
  if (live.range) return `${value}%`;
  if (!live.options) return String(value ?? "");
  return live.options.find((o) => o.value === value)?.label ?? (value ? String(value) : "Default");
}

function matching(options: SettingOption[], asked: string): SettingOption[] {
  const want = plain(asked);
  if (!want) return [];
  const words = (o: SettingOption) => [o.label, String(o.value), ...(o.also ?? [])].map(plain);
  const tests = [
    (w: string) => w === want,
    (w: string) => ` ${w} `.includes(` ${want} `),
    // Part of a word only for a name, never for a number.
    (w: string) => want.length > 2 && !/\d/.test(want) && w.includes(want),
  ];
  for (const test of tests) {
    const hits = options.filter((o) => words(o).some(test));
    if (hits.length) return hits;
  }
  return [];
}

/** The value `asked` means for this setting, or what to tell the bot instead. */
function wanted(setting: CallSetting, live: Live, asked: string, before: SettingValue | null | undefined): { value: SettingValue } | { error: string } {
  const word = plain(asked);
  const accepts = live.range ? `a percentage from ${live.range.min} to ${live.range.max}`
    : live.options ? listed(live).choices.join(", ") : `up to ${MAX_KEYWORD_CHARS} characters`;
  if (word === "back") {
    return before === undefined || before === null ? { error: `${setting.label} hasn't been changed by voice in this call window, so there is nothing to put back.` } : { value: before };
  }
  if (word === "next" && live.next) {
    const value = live.next();
    return value === null ? { error: "There is no other one to try." } : { value };
  }
  if (word === "up" || word === "down") {
    const by = word === "up" ? 1 : -1;
    if (live.range) {
      const { min, max, step } = live.range;
      return { value: Math.min(max, Math.max(min, Number(live.value) + by * step)) };
    }
    const at = live.steps?.indexOf(live.stepFrom ?? live.value ?? "") ?? -1;
    if (live.steps && at >= 0) return { value: live.steps[Math.min(live.steps.length - 1, Math.max(0, at + by))] };
    return { error: `${setting.label} can't go ${word} from ${shown(live, live.value)}. It takes: ${accepts}.` };
  }
  if (live.range) {
    const n = /^\d+(\.\d+)?$/.test(word) ? Number(word) : NaN;
    return n >= live.range.min && n <= live.range.max ? { value: Math.round(n) } : { error: `${setting.label} takes ${accepts}, up, down or back.` };
  }
  if (!live.options) {
    const words = usableKeyword(asked);
    return words && asked.trim().length <= MAX_KEYWORD_CHARS ? { value: words } : { error: `${setting.label} takes words to say, ${accepts}.` };
  }
  const hits = matching(live.options, asked);
  if (hits.length === 1) return { value: hits[0].value };
  if (hits.length > 1) return { error: `“${asked}” fits several: ${hits.slice(0, 8).map((o) => o.label).join(", ")}. Ask which one.` };
  return { error: `${setting.label} has no “${asked}”. It takes: ${accepts}.` };
}

function listed(live: Live): { choices: string[]; more_choices?: number } {
  const all = live.options?.map((o) => o.label) ?? [];
  return { choices: all.slice(0, MAX_CHOICES), ...(all.length > MAX_CHOICES && { more_choices: all.length - MAX_CHOICES }) };
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function readLive(setting: CallSetting, ctx: CallSettingContext): Promise<Live | string> {
  try {
    return await setting.live(ctx);
  } catch (error) {
    return `It couldn't be read: ${reason(error)}`;
  }
}

/** What each setting was before its last change by voice, for "put it back". */
export type EarlierValues = Map<string, SettingValue | null>;

/** Carry out one request. The value returned is read back afterwards, never assumed. */
export async function answerCallSetting(
  asked: { setting?: string | null; value?: string | null },
  ctx: CallSettingContext,
  earlier: EarlierValues,
  settleMs = SETTLE_MS,
): Promise<CallSettingAnswer> {
  if (!asked.setting) {
    return {
      settings: await Promise.all(CALL_SETTINGS.map(async (s) => {
        const live = await readLive(s, ctx);
        return { setting: s.name, label: s.label, ...(typeof live === "string" ? { unavailable: live } : { value: shown(live, live.value) }) };
      })),
    };
  }
  const setting = settingNamed(asked.setting);
  if (!setting) return { error: `There is no setting called “${asked.setting}”. There are: ${CALL_SETTINGS.map((s) => s.name).join(", ")}.` };
  const live = await readLive(setting, ctx);
  if (typeof live === "string") return { error: `${setting.label} can't be changed here. ${live}` };
  const head = { setting: setting.name, label: setting.label };
  if (asked.value == null || !asked.value.trim()) {
    return { ...head, value: shown(live, live.value), changed: false, ...(live.options && listed(live)), note: live.note };
  }
  const key = JSON.stringify([ctx.call().callBot, setting.name]);
  const want = wanted(setting, live, asked.value, earlier.get(key));
  if ("error" in want) return want;
  if (want.value === live.value) {
    const stuck = ["up", "down"].includes(plain(asked.value)) ? "That is as far as it goes." : "It was already set to that.";
    return { ...head, value: shown(live, live.value), changed: false, note: stuck };
  }
  let outcome: unknown;
  try {
    outcome = await live.write(want.value);
  } catch (error) {
    if (error instanceof Unconfirmed) return { error: error.message };
    return { error: `${setting.label} wasn't changed: ${reason(error)}` };
  }
  const deadline = Date.now() + settleMs;
  let now = await readLive(setting, ctx);
  while ((typeof now === "string" || now.value !== want.value) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    now = await readLive(setting, ctx);
  }
  if (typeof now === "string") return { error: `${setting.label} was sent, but can't be confirmed. ${now}` };
  if (now.value !== want.value) return { error: `The device didn't take it: ${setting.label} is still ${shown(now, now.value)}.` };
  earlier.set(key, live.value);
  return { ...head, value: shown(now, now.value), was: shown(live, live.value), changed: true, note: typeof outcome === "string" ? outcome : now.note };
}
