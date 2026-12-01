/** Isolated browser replay: real recovery hook/components, mocked HTTP only. */
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { CloudTurnActions } from "../status/CloudTurnStatus";
import { publishLiveUpstreamStatus, clearLiveUpstreamStatus, type LiveUpstreamStatus } from "../status/liveUpstreamStatus";
import { useResumeTurn } from "./useResumeTurn";
import { useQueuedSteers } from "./queuedSteers";
import { useChatStore } from "../useChatStore";
import { QueuedSteerStatus } from "../QueuedSteerStatus";
import type { ChatStreamContextValue } from "../stream/streamTypes";

export function mountResumeFixture() {
  const botId = "recovery-fixture";
  const turnId = "fixture-turn";
  const initial: LiveUpstreamStatus = { botId, turnId, userMessageId: "fixture-prompt", text: "Model stalled", state: "stalled", phase: "stalled", since: 10, updatedAt: 10 };
  const chatStream: ChatStreamContextValue = {
    streams: {}, activeStream: null, hydratedStreamingBotIds: new Set(),
    getStreamsForBot: () => [], cancelStream: () => { throw new Error("Recovery must never cancel"); },
    clearStream: () => {}, startStream: async () => { throw new Error("Recovery must never start a fresh turn"); },
  };
  useQueuedSteers.setState({ messages: {} });
  useChatStore.getState().setMessages(botId, [{ id: "fixture-prompt", role: "user", content: "Keep existing progress" }]);
  publishLiveUpstreamStatus(initial);
  let setPhase!: (phase: LiveUpstreamStatus["phase"]) => void;
  function Fixture() {
    const [phase, update] = useState(initial);
    setPhase = (next) => { const value = { ...phase, phase: next }; publishLiveUpstreamStatus(value); update(value); };
    const resume = useResumeTurn({ selectedBot: botId, selectedUser: "fixture-user", chatStream });
    const messages = useQueuedSteers((store) => store.messages);
    return <div className="mx-auto max-w-xl space-y-4 p-4 text-white">
      <p>Model stalled · existing work retained</p>
      <CloudTurnActions phase={phase} onResume={resume} onStop={() => { throw new Error("Stop is not recovery"); }} layout="row" />
      {Object.keys(messages).map((id) => <QueuedSteerStatus key={id} messageId={id} />)}
    </div>;
  }
  const host = document.createElement("div");
  host.dataset.resumeFixture = "true";
  document.body.appendChild(host);
  const root = createRoot(host);
  root.render(<Fixture />);
  return { setPhase: (phase: LiveUpstreamStatus["phase"]) => setPhase(phase), cleanup: () => { root.unmount(); host.remove(); clearLiveUpstreamStatus(turnId); } };
}
