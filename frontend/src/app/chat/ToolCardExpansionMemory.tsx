import { createContext, useContext, useState, type ReactNode } from 'react';
import { useToolCardAutoDensity, useToolCardDensitySetting } from './useToolCardDensity';
import type { ToolCardExpansionState } from './toolCardExpansion';

/** Reader choices belong to the pane, not the disposable live/virtual row.
 * No persistence or cross-pane sharing. Only user overrides occupy this map;
 * failed-call opening is derived from call status, so it needs no memory. */
const ExpansionMemory = createContext<Map<string, ToolCardExpansionState> | null>(null);
export function ToolCardExpansionMemory({ children }: { children: ReactNode }) {
  const [setting] = useToolCardDensitySetting();
  const [auto] = useToolCardAutoDensity();
  const density = setting === 'auto' ? `auto:${JSON.stringify(auto)}` : setting;
  // A bulk density change resets even currently-unmounted card overrides.
  const [state, setState] = useState(() => ({ density, memory: new Map<string, ToolCardExpansionState>() }));
  const current = state.density === density ? state : { density, memory: new Map<string, ToolCardExpansionState>() };
  if (current !== state) setState(current);
  return <ExpansionMemory.Provider value={current.memory}>{children}</ExpansionMemory.Provider>;
}
export const useToolCardExpansionMemory = () => useContext(ExpansionMemory);
