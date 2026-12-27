"use client";

import { useMemo } from "react";
import { usePreference } from "@/lib/preferences";
import { useMinimumTextSize } from "@/lib/minimumTextSize";
import { toolHeaderFontSize } from "./toolHeaderTypography";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";

export type ChatBubbleSizeOffset = -1 | 0 | 1 | 2;

export const CHAT_BUBBLE_SIZE_KEY = ACCOUNT_PREF_KEYS.chatBubbleSize;
export const DEFAULT_CHAT_BUBBLE_SIZE_OFFSET: ChatBubbleSizeOffset = 0;

export const CHAT_BUBBLE_SIZE_OPTIONS: ReadonlyArray<{
  value: ChatBubbleSizeOffset;
  label: string;
  title: string;
}> = [
  { value: -1, label: "S", title: "Small chat bubbles" },
  { value: 0, label: "M", title: "Normal chat bubbles" },
  { value: 1, label: "L", title: "Large chat bubbles" },
  { value: 2, label: "XL", title: "Extra-large chat bubbles" },
];

const VALID_OFFSETS = new Set<ChatBubbleSizeOffset>([-1, 0, 1, 2]);

function normalizeOffset(value: unknown): ChatBubbleSizeOffset {
  return typeof value === "number" && VALID_OFFSETS.has(value as ChatBubbleSizeOffset)
    ? (value as ChatBubbleSizeOffset)
    : DEFAULT_CHAT_BUBBLE_SIZE_OFFSET;
}

const SIZE_CLASSES: Record<ChatBubbleSizeOffset, {
  userBody: string;
  assistantBody: string;
  reasoningBody: string;
  reasoningHeader: string;
  bubblePadding: string;
  /** A queued message's 44px line and its fold button: they reach into the
   *  bubble's own padding (TASK-4268). */
  foldLine: string;
  foldButton: string;
  // Font size for tool-call card body text. Fed into the `--tool-fs` CSS
  // custom property on the card root so every nested render helper (which
  // uses `text-tool`) scales with the bubble
  // setting without threading a prop through each one.
  toolText: string;
}> = {
  "-1": {
    userBody: "text-[max(var(--minimum-text-size,12px),14px)] leading-[1.58]",
    assistantBody: "text-[max(var(--minimum-text-size,12px),14px)] leading-6 sm:text-[max(var(--minimum-text-size,12px),16px)] sm:leading-7",
    reasoningBody: "text-[max(var(--minimum-text-size,12px),12.5px)] leading-[1.55]",
    reasoningHeader: "text-[max(var(--minimum-text-size,12px),14.5px)] font-bold leading-snug",
    bubblePadding: "px-2 py-1.5 sm:px-2.5 sm:py-2",
    foldLine: "-my-1.5 sm:-my-2",
    foldButton: "-mt-1.5 -mr-2.5 sm:-mt-2",
    // Small uses the selectable caption base; text-tool still applies the
    // default12px/user floor. Do not reintroduce a second hard12px minimum.
    toolText: "11px",
  },
  0: {
    userBody: "text-[max(var(--minimum-text-size,12px),15px)] leading-[1.68]",
    assistantBody: "text-[max(var(--minimum-text-size,12px),15px)] leading-7 sm:text-[max(var(--minimum-text-size,12px),17px)] sm:leading-8",
    reasoningBody: "text-[max(var(--minimum-text-size,12px),13.5px)] leading-[1.58]",
    reasoningHeader: "text-[max(var(--minimum-text-size,12px),15.5px)] font-bold leading-snug",
    bubblePadding: "px-2.5 py-2 sm:px-3 sm:py-2.5",
    foldLine: "-my-2 sm:-my-2.5",
    foldButton: "-mt-2 -mr-2.5 sm:-mt-2.5",
    toolText: "12px",
  },
  1: {
    userBody: "text-[max(var(--minimum-text-size,12px),16px)] leading-[1.74]",
    assistantBody: "text-[max(var(--minimum-text-size,12px),16px)] leading-8 sm:text-[max(var(--minimum-text-size,12px),18px)] sm:leading-9",
    reasoningBody: "text-[max(var(--minimum-text-size,12px),14.5px)] leading-[1.6]",
    reasoningHeader: "text-[max(var(--minimum-text-size,12px),16.5px)] font-bold leading-snug",
    bubblePadding: "px-3 py-2.5 sm:px-3.5 sm:py-3",
    foldLine: "-my-2.5 sm:-my-3",
    foldButton: "-mt-2.5 -mr-2.5 sm:-mt-3",
    toolText: "13.5px",
  },
  2: {
    userBody: "text-[max(var(--minimum-text-size,12px),17px)] leading-[1.78]",
    assistantBody: "text-[max(var(--minimum-text-size,12px),17px)] leading-8 sm:text-[max(var(--minimum-text-size,12px),19px)] sm:leading-9",
    reasoningBody: "text-[max(var(--minimum-text-size,12px),15.5px)] leading-[1.62]",
    reasoningHeader: "text-[max(var(--minimum-text-size,12px),17.5px)] font-bold leading-snug",
    bubblePadding: "px-3.5 py-3 sm:px-4 sm:py-3.5",
    foldLine: "-my-3 sm:-my-3.5",
    foldButton: "-mt-3 -mr-2.5 sm:-mt-3.5",
    toolText: "15px",
  },
};

export function useChatBubbleSize(): [
  ChatBubbleSizeOffset,
  (value: ChatBubbleSizeOffset) => void,
] {
  const [rawOffset, setRawOffset] = usePreference<ChatBubbleSizeOffset>(
    CHAT_BUBBLE_SIZE_KEY,
    DEFAULT_CHAT_BUBBLE_SIZE_OFFSET,
  );
  return [normalizeOffset(rawOffset), setRawOffset];
}

export function useChatBubbleSizeClasses(): {
  offset: ChatBubbleSizeOffset;
  userBody: string;
  assistantBody: string;
  reasoningBody: string;
  reasoningHeader: string;
  bubblePadding: string;
  foldLine: string;
  foldButton: string;
  toolText: string;
  toolHeaderText: string;
} {
  const [offset] = useChatBubbleSize();
  const [minimum] = useMinimumTextSize();
  return useMemo(() => ({
    offset,
    ...SIZE_CLASSES[offset],
    toolHeaderText: toolHeaderFontSize(SIZE_CLASSES[offset].toolText, minimum),
  }), [offset, minimum]);
}
