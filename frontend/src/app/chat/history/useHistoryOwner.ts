import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { HistoryRequestOwner } from "./historyRequestOwner";

/**
 * The request owner for one transcript scope. Its requests are revoked when the
 * scope changes or the chat unmounts, and only then. React also runs layout
 * cleanups when a Suspense boundary above hides the chat while something else
 * loads (TASK-3937); revoking there dropped the first load with nothing left to
 * restart it, so the chat stayed on "Loading conversation..." once shown again.
 */
export function useHistoryOwner(scope: string): HistoryRequestOwner {
  const owner = useMemo(() => new HistoryRequestOwner(scope), [scope]);
  const committed = useRef(owner);
  // In the same commit as the new scope, before an old response can land.
  useLayoutEffect(() => {
    if (committed.current !== owner) committed.current.invalidate();
    committed.current = owner;
  }, [owner]);
  // Passive cleanups run on unmount but not when Suspense hides the tree.
  useEffect(() => () => owner.invalidate(), [owner]);
  return owner;
}
