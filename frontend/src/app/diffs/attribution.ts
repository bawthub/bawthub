export type DiffOwnershipCandidate = {
  turnId: string;
  botId: string | null;
  confidence: "exact" | "strong" | "partial" | "probable";
  dirtyCoverage: number;
  dirtyHunks: number[];
  prompt: string | null;
  taskLabels: string[];
};

export type DiffOwnership = {
  repository: string;
  state: "owned" | "shared" | "unattributed";
  candidates: DiffOwnershipCandidate[];
  unmatchedChanges: number;
};
