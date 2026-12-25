/** Tests only: give one test a service token and put the environment back afterwards. */
import type { TestContext } from "node:test";

export const TOKEN = "s".repeat(40);

export function withToken(t: TestContext) {
  const previous = process.env.BAWTHUB_SERVICE_TOKEN;
  const previousFile = process.env.BAWTHUB_SERVICE_TOKEN_FILE;
  delete process.env.BAWTHUB_SERVICE_TOKEN_FILE;
  process.env.BAWTHUB_SERVICE_TOKEN = TOKEN;
  t.after(() => {
    if (previous === undefined) delete process.env.BAWTHUB_SERVICE_TOKEN;
    else process.env.BAWTHUB_SERVICE_TOKEN = previous;
    if (previousFile === undefined) delete process.env.BAWTHUB_SERVICE_TOKEN_FILE;
    else process.env.BAWTHUB_SERVICE_TOKEN_FILE = previousFile;
  });
}
