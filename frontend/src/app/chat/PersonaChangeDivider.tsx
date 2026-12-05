import { Drama } from "lucide-react";
import type { Message } from "./messageTypes";

/** llm-bawt's author id for the one row a persona switch appends (TASK-2733). */
export const PERSONA_CHANGE_AUTHOR_ID = "persona-change";
const HEADER = /^\[Persona change: ([^\]\n]+)\]/;

/** The persona a marker switched to, `null` when it was turned off, or
 *  `undefined` when the message is not a persona-change marker. */
export function personaChangeOf(message: Pick<Message, "role" | "author" | "content">): string | null | undefined {
  if (message.role !== "system") return undefined;
  if (message.author?.entityType !== "system" || message.author.entityId !== PERSONA_CHANGE_AUTHOR_ID) return undefined;
  const persona = HEADER.exec(message.content || "")?.[1]?.trim();
  if (!persona) return undefined;
  return persona === "off" ? null : persona;
}

/** A thin divider at the point the bot's persona changed. */
export default function PersonaChangeDivider({ persona }: { persona: string | null }) {
  const label = persona ? `Persona changed to ${persona}` : "Persona turned off";
  return (
    <div role="separator" aria-label={label} data-persona-change={persona ?? "off"}
      className="my-3 flex items-center gap-2 px-2 text-caption text-white/55">
      <span aria-hidden="true" className="h-px flex-1 bg-white/10" />
      <Drama className="size-3.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 truncate">{label}</span>
      <span aria-hidden="true" className="h-px flex-1 bg-white/10" />
    </div>
  );
}
