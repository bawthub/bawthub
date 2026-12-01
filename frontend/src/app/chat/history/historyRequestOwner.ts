/** One transcript window owns its requests. Replacement/navigation revokes old writers. */
export class HistoryRequestOwner {
  private generation = 0;
  private pending: "replace" | "page" | null = null;

  constructor(readonly scope: string) {}

  /** Diagnostics only: the current generation and pending kind. */
  describe() {
    return { generation: this.generation, pending: this.pending };
  }

  invalidate = () => {
    this.generation++;
    this.pending = null;
  };

  begin(kind: "replace" | "page") {
    if (kind === "page" && this.pending !== null) return null;
    const generation = ++this.generation;
    this.pending = kind;
    const isCurrent = () => generation === this.generation;
    return {
      isCurrent,
      finish: () => { if (isCurrent()) this.pending = null; },
    };
  }
}

export type HistoryRequest = NonNullable<ReturnType<HistoryRequestOwner["begin"]>>;
