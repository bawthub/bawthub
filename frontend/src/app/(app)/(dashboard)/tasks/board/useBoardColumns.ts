import { create } from "zustand";
import { persist } from "zustand/middleware";
import { DEVICE_STORE_KEYS } from "@/lib/prefKeys";
import type { BoardView } from "@/lib/taskBoard";
import { DEFAULT_HIDDEN_LANES } from "./boardModel";

type HiddenLanes = Record<BoardView, string[]>;

const defaults = (): HiddenLanes => ({
  kanban: [...DEFAULT_HIDDEN_LANES.kanban],
  status: [...DEFAULT_HIDDEN_LANES.status],
});

interface BoardColumnsStore {
  /** Lane ids the user turned off, per view. A layout preference, so it persists per browser. */
  hidden: HiddenLanes;
  setVisible: (view: BoardView, lane: string, visible: boolean) => void;
  reset: (view: BoardView) => void;
  /**
   * TASK-2922: lanes the user minimized (true) or opened (false) to a rail,
   * by lane id. A lane with no entry follows its default (BoardColumn).
   */
  minimized: Record<string, boolean>;
  setMinimized: (lane: string, minimized: boolean) => void;
}

/** Which board lanes are turned off. Shared by the Columns menu and the board. */
export const useBoardColumns = create<BoardColumnsStore>()(
  persist(
    (set) => ({
      hidden: defaults(),
      setVisible: (view, lane, visible) =>
        set((state) => {
          const current = state.hidden[view];
          const next = visible
            ? current.filter((id) => id !== lane)
            : current.includes(lane) ? current : [...current, lane];
          return { hidden: { ...state.hidden, [view]: next } };
        }),
      reset: (view) => set((state) => ({ hidden: { ...state.hidden, [view]: defaults()[view] } })),
      minimized: {},
      setMinimized: (lane, minimized) => set((state) => ({ minimized: { ...state.minimized, [lane]: minimized } })),
    }),
    {
      name: DEVICE_STORE_KEYS.boardColumns,
      version: 1,
      // v0 kept one flat list of hidden statuses: that was the status view.
      migrate: (persisted, version) => {
        const old = persisted as { hidden?: unknown } | undefined;
        if (version === 0 && Array.isArray(old?.hidden)) {
          return { hidden: { ...defaults(), status: old.hidden.filter((s): s is string => typeof s === "string") } };
        }
        return persisted as { hidden: HiddenLanes };
      },
    },
  ),
);
