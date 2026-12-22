export const UNREADABLE_IMAGE_MESSAGE = "That picture is no longer available. Copy it again, then paste.";

/** The file behind a pasted or picked image is gone (a phone's temporary screenshot, say). */
export class UnreadableImageError extends Error {
  constructor() {
    super(UNREADABLE_IMAGE_MESSAGE);
    this.name = "UnreadableImageError";
  }
}

/** An image file as a data URL; rejects with a message fit to show. */
export function readImageFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => {
      console.warn(`[readImageFile] couldn't read ${file.name}:`, reader.error);
      reject(new UnreadableImageError());
    };
    reader.readAsDataURL(file);
  });
}
