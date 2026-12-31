import type { ChatActionContext } from "@/lib/appActionTypes";

/** A chat for tests: everything available, and `calls` records what an action did. */
export function testChat(overrides: Partial<ChatActionContext> = {}): ChatActionContext & { calls: string[] } {
  const calls: string[] = [];
  const log = (name: string) => (...args: unknown[]) => { calls.push([name, ...args].join(" ").trim()); };
  return {
    calls,
    open: log("open"), toggle: log("toggle"), cycleBot: log("cycle"), stopPlayback: log("stop"),
    paneId: "pane-1", botId: "scout", userId: "sample-user", conversationId: null,
    isAgentBot: true, backend: "claude-code", isPrivate: false, sideUnavailable: null, onSide: false,
    callUnavailable: null, hasVoice: true, voiceSet: true, speakOn: false, memoryApplies: true, hasPersonas: true,
    openConversations: log("conversations"), openPersonas: log("personas"), startPrivateChat: log("private"),
    startSide: async (question) => { calls.push(`side ${question}`.trim()); return true; },
    newChat: async (keep) => log("new")(keep), send: async (text) => log("send")(text), startCall: log("call"), toggleSpeak: log("speak"), schedule: log("schedule"),
    modelChoices: async () => [
      { value: "1", label: "Sonnet 5", aliases: ["claude-sonnet-5"], current: true },
      { value: "2", label: "Opus 5", aliases: ["claude-opus-5"] },
      { value: "3", label: "Local", unavailable: "Its provider isn't usable now." },
    ],
    setModel: async (value) => { calls.push(`model ${value}`); },
    effortChoices: async () => "The model in use has no effort levels.",
    setEffort: async (value) => { calls.push(`effort ${value}`); },
    writeCommand: log("write"),
    ...overrides,
  };
}
