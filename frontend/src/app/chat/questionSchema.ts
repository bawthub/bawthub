/**
 * questionSchema
 * ──────────────
 * Pure parsing of the Claude Agent SDK `AskUserQuestion` tool input
 * (`{ questions: [...] }`) into a normalized shape, shared by the inline
 * read-only record (`InlineQuestion.tsx`) and the docked live picker
 * (`DockedQuestion.tsx`).
 */

export interface AskOption {
  label: string;
  description?: string;
}

export interface AskQuestion {
  question: string;
  header?: string;
  options: AskOption[];
  multiSelect?: boolean;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

export function parseQuestions(args: unknown): AskQuestion[] {
  let value: unknown = args;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  const list = asRecord(value)?.questions;
  if (!Array.isArray(list)) return [];
  const out: AskQuestion[] = [];
  for (const item of list) {
    const q = asRecord(item);
    if (!q) continue;
    const question = typeof q.question === "string" ? q.question : "";
    if (!question) continue;
    const opts: AskOption[] = [];
    if (Array.isArray(q.options)) {
      for (const o of q.options) {
        const or = asRecord(o);
        const label = typeof or?.label === "string" ? or.label : "";
        if (!label) continue;
        opts.push({
          label,
          description: typeof or?.description === "string" ? or.description : undefined,
        });
      }
    }
    out.push({
      question,
      header: typeof q.header === "string" ? q.header : undefined,
      options: opts,
      multiSelect: q.multiSelect === true,
    });
  }
  return out;
}

/**
 * Format the picks + free-text for a set of questions into the responses array
 * the answer endpoint expects.
 */
export function buildResponses(
  questions: AskQuestion[],
  picks: Record<number, Set<string>>,
  freeText: Record<number, string>,
): Array<{ question_id: string; selected: string[]; other?: string }> {
  return questions.map((q, i) => ({
    question_id: q.header || q.question,
    selected: Array.from(picks[i] ?? []),
    other: (freeText[i] ?? "").trim() || undefined,
  }));
}
