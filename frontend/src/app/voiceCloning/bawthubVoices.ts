/** Pocket voices that ship with BawtHub (TASK-3563) or the engine: no recording of the owner's behind them. */
const BUILT_IN = new Set(["alba", "bawthub-female", "bawthub-male"]);

export function isBuiltInPocketVoice(id: string): boolean {
  return BUILT_IN.has(id.replace(/^pocket:/, ""));
}
