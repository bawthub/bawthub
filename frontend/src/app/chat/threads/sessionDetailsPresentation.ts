import { isBareNewConversationCommand } from "../stream/newConversationCommand";
import { isSessionResetReceipt, type ContinuitySource } from "./sessionDetailsApi";

export function sessionDateLabel(value: string | number | null | undefined, compact = false): string {
  if (value == null || value === "") return "Not recorded";
  const date = new Date(typeof value === "number" ? value * 1000 : value);
  if (Number.isNaN(date.getTime())) return "Not recorded";
  return date.toLocaleString(undefined, compact
    ? { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }
    : { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export function isContinuityBookkeeping(message: ContinuitySource): boolean {
  if (!message.available) return false;
  const text = message.content?.trim() ?? "";
  return (message.role === "user" && isBareNewConversationCommand(text))
    || (message.role === "assistant" && isSessionResetReceipt(text));
}

export interface SourceGroup {
  bookkeeping: boolean;
  messages: ContinuitySource[];
}

/** Collapse only consecutive reset bookkeeping; never reorder or drop source references. */
export function groupContinuitySources(messages: ContinuitySource[]): SourceGroup[] {
  const groups: SourceGroup[] = [];
  for (const message of messages) {
    const bookkeeping = isContinuityBookkeeping(message);
    const previous = groups.at(-1);
    if (bookkeeping && previous?.bookkeeping) previous.messages.push(message);
    else groups.push({ bookkeeping, messages: [message] });
  }
  return groups;
}
