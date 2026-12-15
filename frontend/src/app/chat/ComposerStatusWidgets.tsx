"use client";

import React, { useMemo } from "react";
import ComposerWidgetRail, { type ComposerWidget } from "./ComposerWidgetRail";
import ContextPill from "./ContextPill";
import type { Message } from "./useChatStore";
import { useComposerUsage } from "./usage/liveTurnUsage";
import { cacheReuseUntilMs } from "./usage/promptCache";

interface ComposerStatusWidgetsProps {
  messages: Message[];
  selectedBot: string;
  isMobile: boolean;
  isTyping: boolean;
}

export default function ComposerStatusWidgets({
  messages,
  selectedBot,
  isMobile,
  isTyping,
}: ComposerStatusWidgetsProps): React.ReactElement | null {
  const selectedUsage = useComposerUsage(selectedBot, messages);
  const displayedUsage = selectedUsage?.usage;
  const displayedModel = selectedUsage?.model;
  const cacheUntilMs = cacheReuseUntilMs(displayedUsage?.prompt_cache, selectedUsage?.completedAt);
  const widgets = useMemo<ComposerWidget[]>(
    () => [
      {
        id: "latest-context",
        hideWhenTyping: true,
        // TASK-2490: phones keep this out of the composer row; Stop marks an
        // active turn and usage stays in the "…" menu.
        showOnMobile: false,
        content: displayedUsage ? (
          <ContextPill
            usage={displayedUsage}
            selectedBot={selectedBot}
            model={displayedModel ?? null}
            cacheUntilMs={cacheUntilMs}
            showCostOnFace={false}
            compact={isMobile}
          />
        ) : null,
      },
    ],
    [cacheUntilMs, displayedModel, displayedUsage, isMobile, selectedBot],
  );

  return <ComposerWidgetRail isMobile={isMobile} isTyping={isTyping} widgets={widgets} />;
}
