/**
 * Servers the agent bridges load directly (TASK-2845): built in or added by
 * hand to a bridge's own config. Read-only; llm-bawt reports them from what
 * each bridge actually loads, so this page never keeps its own list.
 */
export type BridgeRef = { harness: "claude" | "codex"; backend: string; slot: string };
export type BuiltInServer = {
  name: string; transport: "streamable_http" | "sse" | "stdio"; target: string;
  hand_added: boolean; bridges: BridgeRef[];
};

const HARNESS: Record<BridgeRef["harness"], string> = { claude: "Claude bridge", codex: "Codex bridge" };
export const TRANSPORT: Record<BuiltInServer["transport"], string> = {
  streamable_http: "HTTP", sse: "SSE", stdio: "Local command",
};

/** "Claude bridge (main, house-a) · Codex bridge": one entry per harness, its slots in order. */
export function bridgesLabel(bridges: BridgeRef[]): string {
  const slots = new Map<string, string[]>();
  for (const b of bridges) {
    const label = HARNESS[b.harness] ?? b.backend;
    const slot = b.slot === "mansion" ? "main" : b.slot;
    const list = slots.get(label) ?? [];
    if (!list.includes(slot)) list.push(slot);
    slots.set(label, list);
  }
  return [...slots].map(([label, list]) =>
    (list.length === 1 && list[0] === "main" ? label : `${label} (${list.join(", ")})`)).join(" · ");
}
