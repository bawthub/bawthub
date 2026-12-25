/**
 * questionSchema
 * ──────────────
 * Pure parsing of the Claude Agent SDK `AskUserQuestion` tool input
 * (`{ questions: [...] }`) into a normalized shape, shared by the read-only
 * record (`InlineQuestion.tsx`) and the live picker (`QuestionPicker.tsx`).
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

type AnswerPart = { question_id: string; selected: string[]; other?: string };

/** Split "Yes, build it, make it native" into the options it names and the rest. */
function splitAnswer(question: AskQuestion, text: string): AnswerPart {
  const labels = question.options.map((o) => o.label).sort((a, b) => b.length - a.length);
  const selected: string[] = [];
  let rest = text.trim();
  for (;;) {
    const label = labels.find((l) => !selected.includes(l) && (rest === l || rest.startsWith(`${l}, `)));
    if (!label) break;
    selected.push(label);
    rest = rest.slice(label.length + 2);
  }
  return { question_id: question.header || question.question, selected, other: rest || undefined };
}

/**
 * Read an answer back out of its recorded text, for places that never get the
 * structured one. Two formats exist: the tool result (`"question"="answer"`)
 * and the continuation message (`Header: answer; Header: answer`). Null when
 * the text holds no answer.
 */
export function answersFromText(questions: AskQuestion[], text: string | null | undefined): AnswerPart[] | null {
  if (!text) return null;
  const quoted = questions.some((q) => text.includes(`"${q.question}"="`));
  const marks = questions.map((q) => (quoted ? `"${q.question}"="` : `${q.header || q.question}: `));
  let from = 0;
  const found = marks.map((mark) => {
    const at = text.indexOf(mark, from);
    if (at < 0 || (!quoted && at > 0 && !text.startsWith("; ", at - 2))) return null;
    from = at + mark.length;
    return { at, start: from };
  });
  if (found.every((f) => !f)) return null;
  return questions.map((question, index) => {
    const own = found[index];
    if (!own) return { question_id: question.header || question.question, selected: [] };
    const next = found.slice(index + 1).find((f) => f);
    let answer = text.slice(own.start, next?.at);
    if (!quoted) answer = answer.replace(/; $/, "");
    else if (next) answer = answer.replace(/"[,;]?\s*$/, "");
    else {
      // The tool's closing sentence follows the last answer; a result cut short has neither.
      const end = answer.lastIndexOf('". ');
      answer = end >= 0 ? answer.slice(0, end) : answer.replace(/"\.?\s*$/, "");
    }
    return splitAnswer(question, answer);
  });
}
