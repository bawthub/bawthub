import { create } from "zustand";

/**
 * TASK-4741: another avatar on a pinned bot, "just for now". Held by this
 * window and never saved: it ends when the avatar view moves to another bot or
 * closes. A bot that changes its own avatar while pinned sets this too.
 */
interface AvatarForNow {
  byBot: Readonly<Record<string, string>>;
  wear: (bot: string, modelPath: string) => void;
  end: (bot: string) => void;
}

export const useAvatarForNow = create<AvatarForNow>()((set) => ({
  byBot: {},
  wear: (bot, modelPath) => set((s) => ({ byBot: { ...s.byBot, [bot]: modelPath } })),
  end: (bot) => set((s) => {
    if (!Object.hasOwn(s.byBot, bot)) return s;
    const byBot = { ...s.byBot };
    delete byBot[bot];
    return { byBot };
  }),
}));
