// A TAP-compatible reporter that records the wall time of each isolated test
// file, including the time its worker keeps the event loop alive after tests.
import { tap } from "node:test/reporters";
import { relative } from "node:path";

export const FILE_MARKER = "strict-file-budget";

function diagnostic(message) {
  return { type: "test:diagnostic", data: { nesting: 0, message } };
}

export function fileEvents(source, wallBudgetMs) {
  return (async function* () {
    let completed = 0;
    for await (const event of source) {
      const { type, data } = event;
      // Node's reporter also marks ordinary top-level tests nesting=0. Only the
      // file event has the test file's path as its name.
      const fileEvent = data?.nesting === 0 && data.file &&
        (data.name === relative(process.cwd(), data.file) || data.name === data.file);
      if (type === "test:dequeue" && fileEvent) {
        yield diagnostic(`${FILE_MARKER}:start ${JSON.stringify({ file: data.file })}`);
      }
      yield event;
      if (type === "test:complete" && fileEvent) {
        completed++;
        const wallMs = data.details?.duration_ms;
        yield diagnostic(`${FILE_MARKER}:done ${JSON.stringify({ file: data.file, wallMs,
          overBudget: !Number.isFinite(wallMs) || wallMs > wallBudgetMs })}`);
      }
    }
    yield diagnostic(`${FILE_MARKER}:summary ${JSON.stringify({ completed })}`);
  })();
}

export default async function* fileBudgetReporter(source) {
  const budget = Number(process.env.BAWTHUB_TEST_FILE_WALL_MS);
  if (!Number.isSafeInteger(budget) || budget <= 0) throw new Error("Missing per-file wall-time budget");
  yield* tap(fileEvents(source, budget));
}
