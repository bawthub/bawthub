/**
 * TASK-4805: the iPhone's call screen hands its running call to this page. Its mic goes to the page as
 * the page's call starts (`startCall`), so nothing said is lost; this asks for the rest: what the server
 * needs to go on where that call was (its page there, the words not sent yet, how much of the reply was heard).
 */
import { hasCapability, shellCall, type ShellInfo } from "@/lib/nativeShell";
import { appAnswer } from "./phoneCall";

export interface CallHandover {
  from_page: string;
  unsent_text: string;
  last_response: string | null;
  heard_words: number | null;
}

/** The app waits up to a second for the last words said before the move. */
const ANSWER_MS = 3_000;

export const handsOverCalls = (info: ShellInfo | null) => hasCapability(info, "callHandover");

/** The call this one goes on from, or null. The app then ends its own side of it. */
export async function takeCallHandover(): Promise<CallHandover | null> {
  try {
    const taken = await appAnswer(shellCall<Partial<CallHandover>>("callHandover"), ANSWER_MS);
    if (!taken?.from_page) return null;
    return {
      from_page: taken.from_page,
      unsent_text: taken.unsent_text ?? "",
      last_response: taken.last_response ?? null,
      heard_words: taken.heard_words ?? null,
    };
  } catch (error) {
    console.warn("[shell] the call screen's call couldn't be taken over", error);
    return null;
  }
}
