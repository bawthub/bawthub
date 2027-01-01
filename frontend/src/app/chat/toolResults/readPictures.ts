import { isWritingArgs, type ToolActivityCall } from "../activity/agentActivity";
import { imageAttachments } from "../messageTypes";
import { asRecord, str } from "./parse";
import type { HoldsPictures } from "./summaries";

/** Files Read hands over as a picture. An SVG comes back as text. */
const PICTURE_FILE = /\.(?:png|jpe?g|gif|webp)$/i;

/**
 * Whether a Read's card holds only a picture (TASK-5076). The file name decides,
 * so the card has its place before the result is in and keeps it after. A result
 * without the picture (failed, or from before pictures were kept) is a text card.
 * A picture under any other name keeps a text card's width rather than move.
 */
export function readPictures(call: ToolActivityCall): HoldsPictures {
  if (call.error === true) return false;
  const args = asRecord(call.arguments);
  const named = PICTURE_FILE.test(str(args?.file_path) ?? str(args?.path) ?? "");
  if (!named) return isWritingArgs(call) ? "unsure" : false;
  if (call.status === "pending" || call.result == null) return true;
  return imageAttachments(call.attachments).length > 0;
}
