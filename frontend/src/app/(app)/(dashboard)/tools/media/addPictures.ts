import { chatUploadFile } from "@/lib/uploads";

export const PICTURE_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp"];
/** The backend's limit for one picture (MAX_RAW_UPLOAD_BYTES). */
const MAX_BYTES = 15 * 1024 * 1024;

function reason(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  if (/^unreadable picture/.test(message)) return "this file is damaged or isn't really a picture";
  // The browser's own words for a dropped connection ("Failed to fetch") say nothing useful.
  if (!message || error instanceof TypeError) return "the upload didn't get through. Check your connection and try again";
  return message;
}

/** The one-line result of an upload; each refused file is listed under it. */
export function uploadSummary(added: number, refused: number): string {
  if (!added) return refused === 1 ? "Picture not added" : "No pictures added";
  const done = added === 1 ? "1 picture added" : `${added} pictures added`;
  return refused ? `${done}, ${refused} not added` : done;
}

/**
 * Add pictures to the media library one at a time, at their own resolution.
 * One that can't be added doesn't stop the rest; each gets its own message.
 */
export async function addPictures(
  files: File[], user: string, onProgress: (number: number, file: File) => void,
): Promise<{ added: number; errors: string[] }> {
  let added = 0;
  const errors: string[] = [];
  for (const [index, file] of files.entries()) {
    onProgress(index + 1, file);
    if (!PICTURE_TYPES.includes(file.type)) {
      errors.push(`${file.name}: only JPEG, PNG, GIF and WebP pictures can be added here.`);
    } else if (file.size > MAX_BYTES) {
      errors.push(`${file.name}: this picture is ${(file.size / 1024 ** 2).toFixed(1)} MB, and the limit is 15 MB.`);
    } else {
      try {
        await chatUploadFile(file, { entityId: user, library: true });
        added += 1;
      } catch (error) {
        errors.push(`${file.name}: ${reason(error)}.`);
      }
    }
  }
  return { added, errors };
}
