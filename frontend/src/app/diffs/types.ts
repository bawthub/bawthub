/**
 * Leaf types shared by diff API adapters and diff UI. Keep this module free of
 * React/UI imports so API modules can depend on it without pulling in viewers.
 */

export interface FileDiffContent {
  oldText: string;
  newText: string;
  binary: boolean;
  truncated: boolean;
  unchanged?: boolean;
}
