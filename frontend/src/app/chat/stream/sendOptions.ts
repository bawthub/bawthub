import type { MessageAttachment } from "../messageTypes";
import type { HeldSend } from "./appDownHold";
import type { ResentFiles } from "./sendAnyway";
import type { SteerPriority } from "./steerRequest";

/** False: refused before anything ran, so the words are still the caller's. */
export type SendResult = boolean | void | Promise<boolean | void>;

export interface SendMessageOptions {
  attachments?: MessageAttachment[];
  /** TASK-5051: the files of the refused message this sends again. */
  resent?: ResentFiles;
  /** Flush reset settings only after taking the synchronous submit lock. */
  beforeSend?: () => Promise<unknown>;
  /** TASK-2853: the user confirmed Send anyway on a freeze refusal. */
  sendPastFreeze?: boolean;
  /** TASK-3257/3316: re-send this held message (same id, thread and images);
   * if the app is still down it throws AppStillDownError instead of
   * holding a second copy. */
  held?: HeldSend;
  /** With `held`: a failed send leaves nothing here, the caller keeps the words. `definite`: it can't have arrived. */
  onNotSent?: (reason: string, definite: boolean, error: unknown) => void;
  /** For text given in `overrideText`: resolve once the server took or refused it, false if refused, so the caller can give the words back. */
  confirm?: boolean;
  afterTurn?: boolean; steerPriority?: SteerPriority; // TASK-3514: afterTurn queues a new turn; priority default `next`
}
