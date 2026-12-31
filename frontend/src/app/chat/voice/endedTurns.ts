const LIMIT = 200;

/** Replies that played out here or that the user stopped, newest last. */
export class EndedTurns {
  private turns = new Map<string, { botId: string; how: "played" | "stopped" }>();

  has(botId: string, turnId: string): boolean {
    return this.turns.has(`${botId}|${turnId}`);
  }

  mark(botId: string, turnId: string, how: "played" | "stopped"): void {
    const id = `${botId}|${turnId}`;
    this.turns.delete(id);
    this.turns.set(id, { botId, how });
    if (this.turns.size > LIMIT) this.turns.delete(this.turns.keys().next().value as string);
  }

  /** What [botId]'s stopped replies say next may be heard again. */
  forgetStopped(botId: string): void {
    for (const [id, turn] of [...this.turns]) if (turn.botId === botId && turn.how === "stopped") this.turns.delete(id);
  }
}
