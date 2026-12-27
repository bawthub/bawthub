import { act } from "react";

/** Waits for the step's own result, never a fixed time: a busy host is slow.
 *  On timeout it returns, so the assertion after it names what is missing. */
export async function until(done: () => boolean) {
  const deadline = Date.now() + 15_000;
  do await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
  while (!done() && Date.now() < deadline);
}
