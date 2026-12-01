export function latestTurnRequest() {
  let revision = 0;
  return {
    begin(): () => boolean {
      const current = ++revision;
      return () => current === revision;
    },
    cancel(): void { revision += 1; },
  };
}
