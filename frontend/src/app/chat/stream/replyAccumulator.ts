import type { ReasoningSegment } from "../interleave";
import type { ActiveStream } from "./streamTypes";

const STREAM_PAUSE_NEWLINE_MS = 800;

/** The part of a stream that new reply text or reasoning changes. */
export type ReplySnapshot = Partial<Pick<ActiveStream,
  "content" | "reasoning" | "reasoningUpdatedAt" | "reasoningSegments">>;

/**
 * One reply as it streams in: its text, its reasoning, and where each run of
 * reasoning and each tool call sits in the text. `takePending` hands over what
 * changed since the last call, so tokens inside one frame become one update.
 */
export class ReplyAccumulator {
  content = "";
  private pendingContent = false;
  private pendingReasoning = false;
  /** Client-only plain-chat breaks; a server text_offset excludes them. */
  private clientBreakChars = 0;
  private lastContentAt = 0;
  private needsThoughtBreak = false;
  private reasoning = "";
  private lastReasoningAt = 0;
  // The trailing segment grows in place while the model keeps thinking at the
  // same content offset; `takePending` copies it so React sees each change.
  private readonly segments: ReasoningSegment[] = [];
  /** TASK-3102: tool calls started so far (stamps each reasoning run). */
  private readonly seenToolIds = new Set<string>();
  private toolsSeen = 0;

  constructor(private readonly isAgentBot: boolean) {}

  /** A tool call ended the model's last thought: the next text starts a paragraph. */
  endThought(): void {
    this.needsThoughtBreak = true;
  }

  noteToolCalls(calls: readonly { id?: string }[]): void {
    for (const { id } of calls) {
      if (id && this.seenToolIds.has(id)) continue;
      if (id) this.seenToolIds.add(id);
      this.toolsSeen++;
    }
  }

  /**
   * Where a tool call sits in the text. The server's offset (TASK-367) is used
   * verbatim, so the live anchor matches the one after a refresh; the local
   * count is only for producers that don't stamp it.
   */
  toolOffset(serverOffset: number | null | undefined): number {
    return serverOffset != null ? serverOffset + this.clientBreakChars : this.content.length;
  }

  addContent(text: string): void {
    const now = Date.now();
    const paused = this.lastContentAt > 0 && now - this.lastContentAt >= STREAM_PAUSE_NEWLINE_MS;
    // Client-side paragraph breaks are a PLAIN-CHAT affordance only. Agent
    // backends get authoritative \n\n breaks from the server at tool→text
    // transitions, counted into the SAME char budget that stamps each tool's
    // textOffset (chat_streaming.py `_text_chars` → interleave.ts). An extra,
    // uncounted \n\n here shifts later tool anchors 2 chars early, so buildParts
    // slices mid-word and the tail of the pre-tool word lands in the next
    // bubble (TASK-286).
    const needsBreak = !this.isAgentBot
      && (paused || this.needsThoughtBreak)
      && text.trim().length > 0
      && this.content.trim().length > 0
      && !this.content.endsWith("\n")
      && !text.startsWith("\n");
    if (needsBreak) {
      this.content += "\n\n";
      this.clientBreakChars += 2;
    }
    this.needsThoughtBreak = false;
    this.content += text;
    this.lastContentAt = now;
    this.pendingContent = true;
  }

  /** A SEPARATE lane: never merged into `content`, so it can't reach the saved message (TASK-301). */
  addReasoning(text: string): void {
    this.reasoning += text;
    this.lastReasoningAt = Date.now();
    // Stamp this run with the current content offset (the anchor tool calls
    // use). A new segment opens once text or a tool has come in between: that
    // is where the next bubble or tool slots in.
    const offset = this.content.length;
    const open = this.segments[this.segments.length - 1];
    if (open && open.offset === offset && (open.tools ?? 0) === this.toolsSeen) open.text += text;
    else this.segments.push({ offset, text, tools: this.toolsSeen });
    this.pendingReasoning = true;
  }

  get hasPending(): boolean {
    return this.pendingContent || this.pendingReasoning;
  }

  takePending(): ReplySnapshot | null {
    if (!this.hasPending) return null;
    const snapshot: ReplySnapshot = {
      ...(this.pendingContent ? { content: this.content } : {}),
      ...(this.pendingReasoning ? {
        reasoning: this.reasoning,
        reasoningUpdatedAt: this.lastReasoningAt,
        reasoningSegments: this.segments.map((segment) => ({ ...segment })),
      } : {}),
    };
    this.pendingContent = false;
    this.pendingReasoning = false;
    return snapshot;
  }
}
