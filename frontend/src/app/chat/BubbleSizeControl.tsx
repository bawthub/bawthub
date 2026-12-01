"use client";

import React from "react";
import { Maximize2 } from "lucide-react";
import { SettingsSegmentRow } from "@/lib/ui";
import {
  CHAT_BUBBLE_SIZE_OPTIONS,
  useChatBubbleSize,
} from "./chatBubbleSize";

function BubbleSizeControl(): React.ReactElement {
  const [bubbleSize, setBubbleSize] = useChatBubbleSize();

  return (
    <SettingsSegmentRow
      icon={Maximize2}
      label="Bubbles"
      options={CHAT_BUBBLE_SIZE_OPTIONS}
      value={bubbleSize}
      onChange={setBubbleSize}
    />
  );
}

export default React.memo(BubbleSizeControl);
