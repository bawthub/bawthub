"use client";

import React, { createContext, useContext, useState } from "react";

/**
 * The reader clicked this card open at Min or Med, so it shows everything: no
 * inner scroll box, no excerpt, no fold holding back part of the result
 * (TASK-4483). A card that opened by itself keeps its height limits. Every tool
 * card provides its own value, so a nested card never inherits its container's.
 */
export const ToolFullViewContext = createContext(false);

export const useToolFullView = () => useContext(ToolFullViewContext);

/** Opens and closes the whole card from a control inside its body (a sub-agent's
 *  summary row). Null at Full, where that control keeps its own state. */
export const ToolCardToggleContext = createContext<(() => void) | null>(null);

/** A "Show all" choice. `fixed` in a full view: all of it, and no button. */
export function useShowAll(): { all: boolean; fixed: boolean; toggle: () => void } {
  const fixed = useToolFullView();
  const [chosen, setChosen] = useState(false);
  return { all: fixed || chosen, fixed, toggle: () => setChosen((value) => !value) };
}

/** A native fold inside a result; it starts open in a full view. */
export function ResultFold({ defaultOpen = false, className = "group min-w-0", children, ...rest }: {
  defaultOpen?: boolean;
  className?: string;
  children: React.ReactNode;
} & Omit<React.ComponentProps<"details">, "open">) {
  const full = useToolFullView();
  return (
    <details {...rest} className={className} open={full || defaultOpen} onClick={(event) => event.stopPropagation()}>
      {children}
    </details>
  );
}
