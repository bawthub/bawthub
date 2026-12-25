// Loaded into each test-file process by run-strict-node-tests.mjs --file-linger-ms.
// Records how long the process stayed open after its last test ended. That is
// what a leaked timer or handle costs, and unlike the file's total time it does
// not grow with the host's load.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach } from "node:test";

const dir = process.env.BAWTHUB_TEST_LEAK_DIR;
// The variable reaches Node's test runner too, which has no context and runs no tests itself.
if (dir && process.env.NODE_TEST_CONTEXT) {
  // Only the test file itself reports, not the processes and threads it starts.
  delete process.env.BAWTHUB_TEST_LEAK_DIR;
  // Held here because tests may mock the clock or the filesystem.
  const now = process.hrtime.bigint;
  const write = writeFileSync;
  const path = join(dir, `${process.pid}.json`);
  const record = { file: process.argv[1], startedAt: Date.now() };
  write(path, JSON.stringify(record));
  let lastTestEnd = null;
  afterEach(() => { lastTestEnd = now(); });
  process.on("exit", () => {
    const lingerMs = lastTestEnd === null ? 0 : Number(now() - lastTestEnd) / 1e6;
    write(path, JSON.stringify({ ...record, lingerMs, wallMs: process.uptime() * 1000 }));
  });
}
