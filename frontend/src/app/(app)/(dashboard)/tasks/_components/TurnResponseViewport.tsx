"use client";

import { useEffect, useState } from "react";
import { ChatPaneBotContext } from "@/app/chat/chatPaneBot";
import CompactAssistantTurn from "@/app/chat/CompactAssistantTurn";
import { fetchTurnDetailModel } from "@/app/chat/history/turnDetailSnapshot";
import { useActiveBotStream } from "@/app/chat/useMessageStreamState";
import type { TurnModel } from "@/app/chat/turnModel";

interface HistoricalSnapshot {
  key: string;
  model: TurnModel | null;
}

export default function TurnResponseViewport({
  botId,
  turnId,
  streaming,
  fillContainer = false,
}: {
  botId: string;
  turnId?: string;
  streaming: boolean;
  fillContainer?: boolean;
}) {
  const live = useActiveBotStream(botId);
  const requestKey = !streaming && turnId ? `${botId}:${turnId}` : null;
  const [historical, setHistorical] = useState<HistoricalSnapshot>({ key: "", model: null });

  useEffect(() => {
    if (!requestKey || !turnId) return;

    let cancelled = false;
    void fetchTurnDetailModel(turnId, botId).then((model) => {
      if (!cancelled) setHistorical({ key: requestKey, model });
    });
    return () => {
      cancelled = true;
    };
  }, [requestKey, turnId, botId]);

  const historicalModel = historical.key === requestKey ? historical.model : null;
  const model = streaming ? live.model : historicalModel;

  return (
    <div
      // Keep keyboard events scoped to the scroll region (arrow keys, PgUp/Dn)
      // so they don't reach the outer card's Enter/Space handler. Click events
      // are allowed to bubble — the card's onClick opens the turn detail modal,
      // which is exactly what a click on the response body should do. Any inner
      // interactive control (tools toggle, tool-call cards) stops propagation
      // on its own click so it doesn't ALSO open the modal.
      // Escape passes: an overlay opened from a tool card closes on it.
      onKeyDown={(event) => { if (event.key !== "Escape") event.stopPropagation(); }}
      className={fillContainer ? "flex flex-1 min-h-0 flex-col" : undefined}
    >
      {/* Tool cards look up this bot's open questions and approvals. */}
      <ChatPaneBotContext.Provider value={botId}>
        <CompactAssistantTurn
          model={model}
          loading={!streaming && !!requestKey && historical.key !== requestKey}
          streaming={streaming}
          fillContainer={fillContainer}
        />
      </ChatPaneBotContext.Provider>
    </div>
  );
}
