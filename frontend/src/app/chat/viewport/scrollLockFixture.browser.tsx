// The page scrollLock.browser.tsx scrolls: the real controller over rows it can resize.
import React, { useLayoutEffect, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { configureChatVirtualizer } from './configureChatVirtualizer';
import { NATURAL_CONTENT_STYLE } from './contentFloor';
import { virtualRowStyle } from './transcriptRows';
import { useChatScrollLock } from './useChatScrollLock';
import { AssistantTurn } from '../AssistantTurn';
import { AssistantFooter } from '../AssistantFooter';
import { ReplyFoldButton } from '../ReplyFold';
import { canonicalMessageAuthor } from '../messageAuthor';
import { StreamingHeightLock } from '../StreamingHeightLock';
import type { ToolActivityCall } from '../activity/agentActivity';

const content = Array.from({ length: 36 }, (_, i) => `Reader paragraph ${i}: This exact line must stay in place when the turn finishes.`).join('\n\n');
const tool: ToolActivityCall = { key: 'test-bucket:call', turnId: 'test-turn', messageId: 'test-user', createdAt: '2026-09-28T00:00:00Z', index: 1, iteration: 1, name: 'Bash', arguments: { command: 'read-only fixture' }, result: Array.from({ length: 60 }, (_, i) => `Tool output line ${i}`).join('\n'), status: 'completed', textOffset: 0, toolUseId: 'test-sdk-call' };
type Controller = ReturnType<typeof useChatScrollLock>;
export type State = { botId: string; committed: boolean; above: number; below: number; height: number; present: boolean; banner: boolean; live: boolean; toolTail: boolean; minPreview: boolean; maskedTool: boolean; textTail: number; shortText: boolean };
export type FixtureApi = {
  controller: Controller;
  container: HTMLDivElement;
  set: (patch: Partial<State>) => void;
  reportedHeight: React.RefObject<number>;
};

export function Fixture({ expose, realTurn = false, initiallyEmpty = false, withTools = false, trailingMargin = false }: {
  expose: (api: FixtureApi) => void; realTurn?: boolean; initiallyEmpty?: boolean; withTools?: boolean;
  /** Production shape: a spaced row's bottom margin before MessageList's empty end sentinel. */
  trailingMargin?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [state, set] = useState<State>({ botId: 'scroll-fixture-a', committed: false, above: 900, below: 900, height: 480, present: !initiallyEmpty, banner: true, live: false, toolTail: true, minPreview: false, maskedTool: false, textTail: 0, shortText: false });
  const controller = useChatScrollLock({ botId: state.botId, scrollContainerRef: ref, liveTurn: state.live });
  const reportedHeight = useRef(0);
  const [collapsed, setCollapsed] = useState(false);
  // Exercise TanStack Virtual's mutable instance in this fixture; React Compiler cannot memoize it.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: realTurn ? (state.committed ? 2 : 1) : 0,
    getScrollElement: () => ref.current,
    estimateSize: i => i === 0 ? state.above : reportedHeight.current || 120,
    getItemKey: i => i === 0 ? 'older' : 'terminal', overscan: 16,
  });
  configureChatVirtualizer(virtualizer);
  const totalSize = virtualizer.getTotalSize();
  useLayoutEffect(() => {
    expose({ controller, container: ref.current!, set: patch => set(prev => ({ ...prev, ...patch })), reportedHeight });
  });
  const { restoreLockedAnchor } = controller;
  useLayoutEffect(() => restoreLockedAnchor(), [state, totalSize, restoreLockedAnchor]);
  const turn = <AssistantTurn scrollKey={state.committed ? 'fixture-assistant-id' : 'live:fixture-user'} scrollAlias={state.committed ? 'live:fixture-user' : undefined} content={state.shortText ? 'A short answer after the tool.' : content} reasoning="Completed reasoning appears ABOVE the answer." calls={withTools ? [tool] : []}
    streaming={!state.committed} author={canonicalMessageAuthor('bot', 'scroll-test')} palette={null}
    replyFold={{ collapsed, toggle: () => setCollapsed(value => !value) }} footer={state.committed
      ? <AssistantFooter message={{ id: 'scroll-reply', role: 'assistant', timestamp: tool.createdAt, content }}
        streamState={{ isStreaming: false, startedAt: null }} selectedBot={state.botId} onDelete={() => {}} />
      : <ReplyFoldButton />} />;
  return <div ref={ref} onScroll={controller.handleScroll} onWheelCapture={controller.noteUserScrollIntent}
    onTouchMoveCapture={controller.noteUserScrollIntent}
    style={{ height: state.height, width: '100%', overflowY: 'auto', overflowAnchor: 'none', position: 'relative' }}>
    <div style={{ position: 'relative' }}>
      {state.present && <div data-chat-natural-content style={NATURAL_CONTENT_STYLE}>
        {realTurn ? <>
          <div style={{ height: totalSize, position: 'relative' }}>
            {virtualizer.getVirtualItems().map(item => <div key={item.key} data-index={item.index}
              data-msg-id={String(item.key)} ref={virtualizer.measureElement}
              style={virtualRowStyle(item.start)}>
              {item.index === 0 ? <div style={{ height: state.above }}>Earlier transcript</div> : turn}
            </div>)}
          </div>
          {!state.committed && <div key="live"><StreamingHeightLock active onContentHeight={h => { reportedHeight.current = h; }}>
            {state.banner && <div style={{ height: 30 }}>Upstream status</div>}{turn}
          </StreamingHeightLock></div>}
        </> : <>
          <div data-msg-id="older" style={{ height: state.above }}>Earlier transcript</div>
          <div data-msg-id="reading" style={{ height: 300 }}>Reading anchor</div>
        </>}
        <div data-streaming-height-lock={state.maskedTool ? true : undefined}
          style={state.maskedTool ? { minHeight: state.below + state.textTail } : undefined}>
          <div style={{ display: 'flow-root' }}>
            <div data-scroll-anchor={state.toolTail ? 'tool:fixture-tail' : undefined} data-tool-expanded="false"
              data-tool-layout-policy='["minimal",null]' data-tool-failed="false" data-tool-status={state.minPreview ? 'pending' : 'completed'}
              style={{ height: state.below, marginBottom: trailingMargin ? 12 : undefined }}>
              {state.minPreview && <span className="tool-card-body tool-auto-preview" style={{ position: 'absolute', width: 0, height: 0 }} aria-label="Tool running" />}
            </div>
          </div>
        </div>
        {!state.maskedTool && <div style={{ height: state.textTail }} />}
      </div>}
    </div>
  </div>;
}
