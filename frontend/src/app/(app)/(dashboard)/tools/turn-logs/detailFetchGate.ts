// Turn detail is fetched either explicitly (click, j/k, list load) or by the
// selection effect. Explicit loads claim the id so the effect, which runs
// right after the same selection change, doesn't issue a second request.
export function detailFetchGate() {
  let lastId: string | null = null;
  return {
    claim(turnId: string) {
      lastId = turnId;
    },
    shouldFetchOnSelect(turnId: string | null): boolean {
      if (!turnId) {
        lastId = null;
        return false;
      }
      if (lastId === turnId) return false;
      lastId = turnId;
      return true;
    },
  };
}
