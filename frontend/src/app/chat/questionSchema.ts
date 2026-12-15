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

const ORDINALS: Record<string, number> = {
  one: 1, first: 1, two: 2, second: 2, three: 3, third: 3, four: 4, fourth: 4,
  five: 5, fifth: 5, six: 6, sixth: 6, seven: 7, seventh: 7, eight: 8, eighth: 8,
  nine: 9, ninth: 9, ten: 10, tenth: 10,
};

function normalizeSpoken(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean)
    .join(" ");
}

/**
 * TASK-3251: the option a short reply names, for answering a question by
 * voice (or a typed "2"). Only single-question, single-select forms qualify.
 * Accepts the option's label ("Yes, ship it"), its number ("two", "option 2",
 * "the second one") or a first word only that option starts with ("yes").
 * Anything else returns null and is sent as an ordinary message.
 */
export function matchSpokenOption(text: string, questions: AskQuestion[]): string | null {
  if (questions.length !== 1 || questions[0].multiSelect) return null;
  const options = questions[0].options;
  if (!options.length) return null;
  const said = normalizeSpoken(text);
  if (!said) return null;
  const labels = options.map((o) => normalizeSpoken(o.label));
  const exact = labels.indexOf(said);
  if (exact >= 0) return options[exact].label;
  let numbered = said
    .replace(/^(?:go with |pick |choose )/, "")
    .replace(/^(?:option |number |the )/, "");
  // "the second one", "two please": drop a trailing filler word.
  numbered = numbered.replace(/ (?:one|option|please)$/, "");
  const n = /^\d+$/.test(numbered) ? Number(numbered) : ORDINALS[numbered];
  if (n && n >= 1 && n <= options.length) return options[n - 1].label;
  const starts = labels.flatMap((label, i) => (label.split(" ")[0] === said ? [i] : []));
  return starts.length === 1 ? options[starts[0]].label : null;
}

/** The oldest open question a reply answers, with the option it names. */
export function spokenAnswerTarget<R extends { arguments?: unknown; receivedAt: number }>(
  bucket: Record<string, R> | undefined,
  text: string,
): { row: R; label: string; questionKey: string } | null {
  const oldest = Object.values(bucket ?? {}).sort((a, b) => a.receivedAt - b.receivedAt)[0];
  if (!oldest) return null;
  const questions = parseQuestions(oldest.arguments);
  const label = matchSpokenOption(text, questions);
  if (!label) return null;
  return { row: oldest, label, questionKey: questions[0].header || questions[0].question };
}
