import { clip, num, str, toolArgs } from "../toolResults/parse";
import { foundItClosed, type BrowseStep } from "./browseSessions";

/** Each action as it runs, once done, and in "Couldn’t …". */
const VERBS: Record<string, readonly [string, string, string]> = {
  open: ["Opening", "Opened", "open"],
  read: ["Reading", "Read", "read"],
  look: ["Looking at", "Looked at", "look at"],
  click: ["Clicking", "Clicked", "click"],
  type: ["Typing", "Typed", "type"],
  key: ["Pressing", "Pressed", "press"],
  scroll: ["Scrolling", "Scrolled", "scroll"],
  back: ["Going", "Went", "go"],
  handoff: ["Handing", "Handed", "hand"],
  done: ["Closing", "Closed", "close"],
};

/** What a step did, in a sentence, from its request and the page's title; `before` is the step ahead of it. */
export function saidOf(step: BrowseStep, before?: BrowseStep): string {
  const args = toolArgs(step.call.arguments);
  const target = str(args.target) && `“${clip(str(args.target)!, 60)}”`;
  if (foundItClosed(step)) return "The browser had already closed.";
  if (step.failed && target && step.error?.includes("doesn't show")) return `Couldn’t find ${target}.`;
  const page = step.title ?? "the page";
  const verbs = VERBS[step.action];
  if (!verbs) return step.pending ? "Working in the browser…" : step.failed ? "That step didn’t work." : `Used ${step.action || "the browser"}.`;
  const what = {
    open: step.title ?? clip(str(args.url)?.replace(/^https?:\/\/(?:www\.)?/, "") ?? "a page", 60),
    read: page,
    look: page,
    click: target ?? "on the page",
    type: [str(args.text) ? `“${clip(str(args.text)!, 40)}”` : "", target && `in ${target}`].filter(Boolean).join(" ") || "on the page",
    key: str(args.text) ?? "a key",
    scroll: (num(args.amount) ?? 1) < 0 ? "up" : "down",
    back: "back",
    handoff: "the page to you",
    done: "the browser",
  }[step.action];
  if (step.failed) return `Couldn’t ${verbs[2]} ${what}.`;
  if (step.pending) return `${verbs[0]} ${what}…`;
  // A step that led somewhere else says where.
  const led = ["click", "key", "back"].includes(step.action) && step.title && step.title !== before?.title;
  return `${verbs[1]} ${what}.${led ? ` ${clip(step.title!, 60)} opened.` : ""}`;
}
