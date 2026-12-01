import type { StoreApi, UseBoundStore } from "zustand";
import type { ChangedFilesSummary } from "./types";
import type { LiveChangedFilesTurn } from "./liveChangedFiles";

interface LiveChangedFilesState {
  liveChangedFilesByBot?: Record<string, Record<string, LiveChangedFilesTurn>>;
  setLiveChangedFiles?: (
    botId: string,
    turnId: string,
    summary: ChangedFilesSummary,
    updatedAt: number,
  ) => void;
  clearLiveChangedFiles?: (botId: string, turnId?: string) => void;
}

/**
 * Upgrade a window-pinned Zustand store created by an older HMR module.
 *
 * BawtHub deliberately preserves the chat store across module evaluation. That
 * also preserves its old action set, so adding a field/action to the factory is
 * not enough for already-open tabs. Install the live changed-files slice in
 * place before components or SSE handlers read it.
 */
export function installLiveChangedFilesSlice<T extends object>(
  store: UseBoundStore<StoreApi<T>>,
): void {
  const current = store.getState() as T & LiveChangedFilesState;
  if (
    current.liveChangedFilesByBot &&
    typeof current.setLiveChangedFiles === "function" &&
    typeof current.clearLiveChangedFiles === "function"
  ) {
    return;
  }

  const setLiveChangedFiles = (
    botId: string,
    turnId: string,
    summary: ChangedFilesSummary,
    updatedAt: number,
  ) => {
    store.setState((rawState) => {
      const state = rawState as T & LiveChangedFilesState;
      return {
        liveChangedFilesByBot: {
          ...(state.liveChangedFilesByBot ?? {}),
          [botId]: {
            ...(state.liveChangedFilesByBot?.[botId] ?? {}),
            [turnId]: { summary, updatedAt },
          },
        },
      } as unknown as Partial<T>;
    });
  };

  const clearLiveChangedFiles = (botId: string, turnId?: string) => {
    store.setState((rawState) => {
      const state = rawState as T & LiveChangedFilesState;
      const currentBot = state.liveChangedFilesByBot?.[botId];
      if (!currentBot) return {} as unknown as Partial<T>;
      const rest = { ...(state.liveChangedFilesByBot ?? {}) };
      if (!turnId) {
        delete rest[botId];
        return { liveChangedFilesByBot: rest } as unknown as Partial<T>;
      }
      if (!(turnId in currentBot)) return {} as unknown as Partial<T>;
      const next = { ...currentBot };
      delete next[turnId];
      if (Object.keys(next).length === 0) delete rest[botId];
      else rest[botId] = next;
      return { liveChangedFilesByBot: rest } as unknown as Partial<T>;
    });
  };

  store.setState({
    liveChangedFilesByBot: current.liveChangedFilesByBot ?? {},
    setLiveChangedFiles,
    clearLiveChangedFiles,
  } as unknown as Partial<T>);
}
