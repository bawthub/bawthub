/** Bind a review to the description bytes shown to the reviewer. */
export async function descriptionReviewRevision(description: string | null): Promise<string | undefined> {
  if (description === null || !globalThis.crypto?.subtle) return undefined;
  const bytes = new TextEncoder().encode(description);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return `description:sha256:${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}
