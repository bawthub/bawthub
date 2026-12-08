"use client";

import { useCallback, useEffect, useRef } from "react";
import { usePreference } from "@/lib/preferences";
import {
  GAP,
  TILE_ORDER_KEY,
  mergeTileOrder,
  pruneTrailingGaps,
  withHiddenRestored,
} from "./order";
import { accountPreferenceDefault } from "@/lib/productDefaults";

const DEFAULT_TILE_ORDER = accountPreferenceDefault<string[]>(TILE_ORDER_KEY, []);

/**
 * Persistence half of the action-tile grid order (the DnD half is
 * SortableActionTileGrid). Wraps the pure algorithms in order.ts around the
 * per-user preferences store.
 *
 * The saved value is the FULL sequence — real keys (hidden tiles included,
 * e.g. agent-prefix on a chat bot) plus gap tokens. The returned display
 * sequence contains gaps + currently-visible keys only; hidden keys re-insert
 * at their previous index on every commit, so switching bots never loses a
 * hidden tile's slot. Tiles added later are appended in default order (the
 * config's `order` field is only the default arrangement).
 */
export function useActionTileOrder(defaultKeys: string[], visibleKeys: string[]) {
  const [savedOrder, setSavedOrder] = usePreference<string[]>(TILE_ORDER_KEY, DEFAULT_TILE_ORDER);
  const fullOrder = mergeTileOrder(savedOrder, defaultKeys);
  const visibleSet = new Set(visibleKeys);
  const orderedVisibleSeq = pruneTrailingGaps(
    fullOrder.filter((k) => k === GAP || visibleSet.has(k)),
  );

  // Commit is a stable callback reading current state through a ref.
  const ref = useRef({ fullOrder, visibleSet });
  useEffect(() => {
    ref.current = { fullOrder, visibleSet };
  });

  const commitVisibleSeq = useCallback(
    (newSeq: string[]) => {
      const { fullOrder: full, visibleSet: vis } = ref.current;
      setSavedOrder(withHiddenRestored(full, vis, newSeq));
    },
    [setSavedOrder],
  );

  return { orderedVisibleSeq, commitVisibleSeq };
}
