/** TASK-4484: what a card says about a Playground artifact. Shared by the server's list and live task events. */
export type PlaygroundCardState = "needs_you" | "done" | null;

/** Whether a card's spec_artifacts or check_links mention this artifact. */
export function namesArtifact(value: unknown, id: string): boolean {
  return new RegExp(`${id}(?![0-9A-Za-z])`).test(JSON.stringify(value ?? null));
}

/** Only a card in NEEDS_USER whose "Where to look" links name the artifact is asking about it. */
export function cardStateOf(id: string, card: { status: string; checkLinks?: unknown }): PlaygroundCardState {
  if (card.status === "COMPLETED") return "done";
  return card.status === "NEEDS_USER" && namesArtifact(card.checkLinks, id) ? "needs_you" : null;
}
