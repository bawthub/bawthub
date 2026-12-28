// Run against dev Vite (no backend writes):
// await (await import('/src/app/chat/viewport/scrollLock.browser.tsx')).runScrollLockBrowserTests()
// Real React + ResizeObserver + browser clamping; node reducer tests cannot cover these.
import React, { useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useVirtualizer } from '@tanstack/react-virtual';
import { configureChatVirtualizer } from './configureChatVirtualizer';
import { NATURAL_CONTENT_STYLE } from './contentFloor';
import { virtualRowStyle } from './transcriptRows';
import { createLayoutFrameSampler } from './layoutFrame.browser';
import { useChatScrollLock } from './useChatScrollLock';
import { AssistantTurn } from '../AssistantTurn';
import { AssistantFooter } from '../AssistantFooter';
import { ReplyFoldButton } from '../ReplyFold';
import { canonicalMessageAuthor } from '../messageAuthor';
import { StreamingHeightLock } from '../StreamingHeightLock';
import { ToolCardExpansionMemory } from '../ToolCardExpansionMemory';
import type { ToolActivityCall } from '../activity/agentActivity';

const frames = async (count = 4) => {
  for (let i = 0; i < count; i++) await new Promise(requestAnimationFrame);
};
const content = Array.from({ length: 36 }, (_, i) => `Reader paragraph ${i}: This exact line must stay in place when the turn finishes.`).join('\n\n');
const tool: ToolActivityCall = { key: 'test-bucket:call', turnId: 'test-turn', messageId: 'test-user', createdAt: '2026-09-28T00:00:00Z', index: 1, iteration: 1, name: 'Bash', arguments: { command: 'read-only fixture' }, result: Array.from({ length: 60 }, (_, i) => `Tool output line ${i}`).join('\n'), status: 'completed', textOffset: 0, toolUseId: 'test-sdk-call' };
type Controller = ReturnType<typeof useChatScrollLock>;
type State = { botId: string; committed: boolean; above: number; below: number; height: number; present: boolean; banner: boolean; live: boolean; toolTail: boolean; minPreview: boolean; maskedTool: boolean; textTail: number; shortText: boolean };
type FixtureApi = {
  controller: Controller;
  container: HTMLDivElement;
  set: (patch: Partial<State>) => void;
  reportedHeight: React.RefObject<number>;
};

function Fixture({ expose, realTurn = false, initiallyEmpty = false, withTools = false, trailingMargin = false }: {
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

export async function runScrollLockBrowserTests(width = 900, captureFold?: (state: 'expanded' | 'folded') => Promise<void>) {
  const results: { name: string; ok: boolean; detail: unknown }[] = [];
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;top:0;left:0;width:${width}px;z-index:2147483647;background:#111;color:white;`;
  document.body.append(host);
  let root = createRoot(host);
  const queryClient = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  let api!: FixtureApi;
  const mount = async (realTurn = false, initiallyEmpty = false, withTools = false, trailingMargin = false) => {
    flushSync(() => root.unmount());
    root = createRoot(host);
    flushSync(() => root.render(<QueryClientProvider client={queryClient}><ToolCardExpansionMemory><Fixture realTurn={realTurn} initiallyEmpty={initiallyEmpty} withTools={withTools} trailingMargin={trailingMargin} expose={value => { api = value; }} /></ToolCardExpansionMemory></QueryClientProvider>));
    await frames();
  };
  const change = async (patch: Partial<State>, sample?: () => number) => {
    flushSync(() => api.set(patch));
    const samples = sample ? [sample()] : [];
    for (let i = 0; i < (sample ? 12 : 4); i++) {
      await frames(1);
      if (sample) samples.push(sample());
    }
    return samples;
  };
  const position = (el: Element) => el.getBoundingClientRect().top - api.container.getBoundingClientRect().top;
  const lockAt = async (top: number) => {
    api.controller.setScrollSuspended(true);
    api.container.scrollTop = top;
    await frames(2);
    api.controller.setScrollSuspended(false);
    api.controller.lock();
    await frames(2);
  };
  const record = (name: string, ok: boolean, detail: unknown) => results.push({ name, ok, detail });
  const resizeErrors: string[] = [];
  const onError = (event: ErrorEvent) => {
    if (/ResizeObserver loop/i.test(event.message)) resizeErrors.push(event.message);
  };
  window.addEventListener('error', onError);
  try {
    await mount(true);
    const paragraph = () => Array.from(host.querySelectorAll('p')).find(p => p.textContent?.startsWith('Reader paragraph 12:'))!;
    api.controller.setScrollSuspended(true);
    const paragraphTop = position(paragraph()) + api.container.scrollTop;
    await lockAt(paragraphTop - 70);
    const before = position(paragraph());
    const textFrames = await change({ committed: true }, () => position(paragraph()));
    record('live → committed reasoning preserves reader text every frame', textFrames.every(top => Math.abs(top - before) <= 1) && api.controller.snapshotRef.current.mode === 'locked', { before, frames: textFrames, mode: api.controller.snapshotRef.current.mode });

    await mount(true);
    const naturalTurnHeight = host.querySelector('[data-assistant-bubble]')!.parentElement!.parentElement!.parentElement!.parentElement!.getBoundingClientRect().height;
    record('height lock measures answer plus upstream banner', api.reportedHeight.current > 500, { reported: api.reportedHeight.current, naturalTurnHeight });
    await change({ banner: false });
    record('height observation survives banner removal', api.reportedHeight.current > 500, { reported: api.reportedHeight.current });

    await mount();
    await lockAt(820);
    const reader = () => host.querySelector('[data-msg-id="reading"]')!;
    const held = position(reader());
    await change({ above: 1040 });
    record('growth above visible row holds pixel', Math.abs(position(reader()) - held) <= 1, { before: held, after: position(reader()) });
    await change({ below: 0 });
    record('tail shrink cannot clamp locked reader', Math.abs(position(reader()) - held) <= 1 && api.controller.snapshotRef.current.mode === 'locked', { before: held, after: position(reader()), floor: (api.container.firstElementChild as HTMLElement).style.minHeight });
    await change({ height: 600 });
    record('viewport resize preserves locked pixel', Math.abs(position(reader()) - held) <= 1, { before: held, after: position(reader()) });
    api.controller.followBottom({ settle: true });
    await frames(8);
    record('completion/focus follow requests respect lock', api.controller.snapshotRef.current.mode === 'locked' && Math.abs(position(reader()) - held) <= 1, api.controller.snapshotRef.current);
    api.controller.unlockAndFollow({ settle: true });
    await frames(8);
    record('explicit unlock follows and removes phantom room', api.controller.snapshotRef.current.mode === 'following' && !(api.container.firstElementChild as HTMLElement).style.minHeight && Math.abs(api.container.scrollHeight - api.container.clientHeight - api.container.scrollTop) <= 1, api.controller.snapshotRef.current);
    await change({ below: 700 });
    record('unlocked content growth follows bottom', Math.abs(api.container.scrollHeight - api.container.clientHeight - api.container.scrollTop) <= 1, api.controller.snapshotRef.current);
    api.controller.followBottom({ settle: true });
    api.controller.setScrollSuspended(true);
    api.container.scrollTop = 200;
    await frames(8);
    record('navigation cancels queued follow frames', api.container.scrollTop === 200, { top: api.container.scrollTop });

    await mount(true, false, true);
    const card = () => host.querySelector<HTMLElement>('[data-tool-expanded]')!;
    if (card().dataset.toolExpanded !== 'true') {
      card().querySelector<HTMLElement>('[role="button"]')!.click();
      await frames();
    }
    await frames(12);
    const cardHeight = card().getBoundingClientRect().height;
    const toolBody = () => Array.from(card().querySelectorAll('pre')).at(-1) ?? card();
    await lockAt(position(toolBody()) + api.container.scrollTop + 120);
    const cardTop = position(toolBody());
    const toolFrames = await change({ committed: true }, () => position(toolBody()));
    record('expanded tool survives live subtree replacement', card().dataset.toolExpanded === 'true' && Math.abs(card().getBoundingClientRect().height - cardHeight) <= 1, { before: cardHeight, after: card().getBoundingClientRect().height });
    record('reader inside expanded tool stays in place every frame', toolFrames.every(top => Math.abs(top - cardTop) <= 1), { before: cardTop, frames: toolFrames });

    await mount(true, false, true);
    const foldButton = () => host.querySelector<HTMLButtonElement>('[data-reply-fold-button]')!;
    const preview = () => host.querySelector<HTMLButtonElement>('[data-reply-fold-preview]');
    const originalCard = card();
    const expanded = foldButton().getAttribute('aria-expanded') === 'true';
    await lockAt(api.container.scrollTop + position(foldButton()) - 260);
    const foldTop = position(foldButton());
    await captureFold?.('expanded');
    foldButton().click();
    await frames(4);
    const folded = foldButton().getAttribute('aria-expanded') === 'false' &&
      preview()?.textContent?.includes('Reader paragraph 0') && !host.querySelector('[data-assistant-bubble] .chat-markdown');
    const heldFoldTop = position(foldButton());
    const cardStayedVisible = card() === originalCard && !!originalCard.getClientRects().length;
    await captureFold?.('folded');
    await change({ committed: true });
    const stillFolded = !!preview() && foldButton().getAttribute('aria-expanded') === 'false';
    const hitBox = foldButton().getBoundingClientRect();
    const actionRow = foldButton().parentElement!;
    const rowHeight = actionRow.getBoundingClientRect().height;
    const iconHeight = foldButton().querySelector('svg')!.getBoundingClientRect().height;
    const hits = [1, hitBox.height / 2, hitBox.height - 1].map(y => foldButton().contains(document.elementFromPoint(hitBox.left + hitBox.width / 2, hitBox.top + y)));
    record('finished fold button fits its action row and is hit across its height',
      hitBox.width >= 28 && hitBox.height >= 28 && rowHeight <= hitBox.height + 1 && iconHeight === 16 && hits.every(Boolean) && actionRow.scrollWidth <= actionRow.clientWidth,
      { width: hitBox.width, height: hitBox.height, rowHeight, iconHeight, hits });
    preview()?.click();
    await frames(4);
    record('reply fold keeps cards visible and can expand from the preview after completion',
      !!(expanded && folded && cardStayedVisible && stillFolded && !preview() &&
      foldButton().getAttribute('aria-expanded') === 'true' && !!card().getClientRects().length &&
      Math.abs(heldFoldTop - foldTop) <= 1), { expanded, folded, cardStayedVisible, stillFolded, foldTop, heldFoldTop });

    await mount();
    api.container.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -300 }));
    api.container.scrollTop -= 300;
    await frames();
    record('wheel away from bottom locks', api.controller.snapshotRef.current.mode === 'locked', api.controller.snapshotRef.current);
    await change({ below: 0 });
    await new Promise(resolve => setTimeout(resolve, 450));
    await frames();
    record('completion during gesture window cannot unlock', api.controller.snapshotRef.current.mode === 'locked', api.controller.snapshotRef.current);
    // A real downward scroll to the (possibly preserved) bottom must unlock.
    api.container.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 2000 }));
    api.container.scrollTop = api.container.scrollHeight;
    await frames();
    record('user return to bottom releases lock', api.controller.snapshotRef.current.mode === 'following', api.controller.snapshotRef.current);

    // A native scrollbar can move before the frame pin without wheel/key input.
    // Both sides of the 100px re-follow threshold must accept that movement.
    for (const offset of [40, 160]) {
      await mount();
      await change({ live: true });
      const pinnedTop = api.container.scrollTop;
      // Real scrollbar drags press on the container itself (TASK-2687).
      api.container.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse', clientX: api.container.getBoundingClientRect().right - 4 }));
      api.container.scrollTop -= offset;
      api.controller.pinIfFollowing();
      const nativeHeld = api.container.scrollTop;
      await change({ below: 1100 });
      record(`native ${offset}px scroll beats a stream pin before the scroll event`,
        api.controller.snapshotRef.current.mode === 'locked' && nativeHeld === pinnedTop - offset && api.container.scrollTop === nativeHeld,
        { nativeHeld, top: api.container.scrollTop, mode: api.controller.snapshotRef.current.mode });
      window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'mouse' }));
    }

    // TASK-2687: a clamp-down plus stream growth before one scroll event, with
    // no gesture, is layout, not the reader: following must survive it.
    await mount();
    await change({ live: true });
    await new Promise(resolve => setTimeout(resolve, 450));
    api.container.scrollTop -= 60;
    api.controller.pinIfFollowing();
    await change({ below: 1100 });
    await frames();
    record('layout clamp plus growth never self-locks', api.controller.snapshotRef.current.mode === 'following', api.controller.snapshotRef.current);

    await mount();
    await change({ live: true });
    api.controller.unlockAndFollow();
    await frames(4);
    api.container.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -40 }));
    (host.querySelector('[data-scroll-anchor="tool:fixture-tail"]') as HTMLElement).style.height = '870px';
    api.container.scrollTop = api.container.scrollHeight - api.container.clientHeight - 40;
    await frames(2);
    const shrinkHeld = api.container.scrollTop;
    await new Promise(resolve => setTimeout(resolve, 450));
    await change({ below: 930 });
    record('wheel up inside the bottom threshold survives same-frame tool shrink',
      api.controller.snapshotRef.current.mode === 'locked' && api.container.scrollTop === shrinkHeld,
      { shrinkHeld, top: api.container.scrollTop, mode: api.controller.snapshotRef.current.mode });

    await mount();
    await lockAt(820);
    const gestureReader = () => host.querySelector('[data-msg-id="reading"]')!;
    const gestureBefore = position(gestureReader());
    // Native scroll and a streamed size update can arrive in the same event.
    // The new reader position must become the anchor, not the one from lockAt.
    api.controller.noteUserScrollIntent({ deltaY: -120 });
    (host.querySelector('[data-msg-id="older"]') as HTMLElement).style.height = '1020px';
    api.container.scrollTop -= 120;
    await frames(3);
    const gestureAfter = position(gestureReader());
    await new Promise(resolve => setTimeout(resolve, 460));
    await frames(6);
    record('reader scroll during stream growth becomes the new anchor',
      Math.abs(gestureAfter - gestureBefore) > 1 && Math.abs(position(gestureReader()) - gestureAfter) <= 1,
      { before: gestureBefore, moved: gestureAfter, settled: position(gestureReader()), mode: api.controller.snapshotRef.current.mode });

    await mount();
    await lockAt(820);
    const touch = (y: number) => new Touch({ identifier: 0, target: api.container, clientX: 100, clientY: y });
    api.container.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [touch(200)] }));
    api.container.dispatchEvent(new TouchEvent('touchmove', { bubbles: true, touches: [touch(260)] }));
    (host.querySelector('[data-msg-id="older"]') as HTMLElement).style.height = '1020px';
    api.container.scrollTop -= 120;
    await frames(3);
    const touchAfter = position(gestureReader());
    api.container.dispatchEvent(new TouchEvent('touchend', { bubbles: true, touches: [] }));
    await new Promise(resolve => setTimeout(resolve, 1550));
    await frames(6);
    record('touch scroll through streaming growth survives momentum expiry',
      Math.abs(position(gestureReader()) - touchAfter) <= 1 && api.controller.snapshotRef.current.mode === 'locked',
      { moved: touchAfter, settled: position(gestureReader()), mode: api.controller.snapshotRef.current.mode });

    // iOS momentum can coast past the intent window with no touch events. The
    // coasted position must become the anchor; a later unrelated DOM mutation
    // used to snap the reader back to where the window expired.
    const coastReader = () => host.querySelector('[data-msg-id="older"]')!;
    const coastBefore = position(coastReader());
    for (let i = 0; i < 8; i++) { api.container.scrollTop -= 15; await frames(1); }
    const coasted = position(coastReader());
    (host.querySelector('[data-chat-natural-content]') as HTMLElement).append(document.createElement('span'));
    await frames(6);
    record('late momentum past the intent window holds the coasted position',
      Math.abs(coasted - coastBefore) > 1 && Math.abs(position(coastReader()) - coasted) <= 1
        && api.controller.snapshotRef.current.mode === 'locked',
      { before: coastBefore, coasted, settled: position(coastReader()), mode: api.controller.snapshotRef.current.mode });

    // A small scroll-up inside the re-follow threshold is still the reader
    // leaving the bottom. It used to stay "following", so the next unrelated
    // idle mutation or resize pinned the view straight back down.
    await mount();
    api.controller.unlockAndFollow({ settle: true });
    await frames(8);
    const nudged = () => host.querySelector('[data-msg-id="reading"]')!;
    api.container.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -40 }));
    api.container.scrollTop -= 40;
    await frames();
    const nudgedTop = position(nudged());
    await new Promise(resolve => setTimeout(resolve, 450)); // gesture window expires
    (host.querySelector('[data-chat-natural-content]') as HTMLElement).append(document.createElement('span'));
    await change({ height: 479 });
    record('small scroll-up inside the bottom threshold survives idle mutation and resize',
      api.controller.snapshotRef.current.mode === 'locked' && Math.abs(position(nudged()) - nudgedTop) <= 1,
      { before: nudgedTop, after: position(nudged()), mode: api.controller.snapshotRef.current.mode });
    api.container.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 40 }));
    api.container.scrollTop += 20;
    await frames();
    record('scrolling back toward the bottom from a nudge resumes following',
      api.controller.snapshotRef.current.mode === 'following', api.controller.snapshotRef.current);

    // Only a measured Min running preview collapse reserves room; growth fills it.
    await mount();
    await change({ live: true, minPreview: true });
    api.controller.unlockAndFollow({ settle: true });
    await frames(8);
    const followed = () => host.querySelector('[data-msg-id="reading"]')!;
    const floorPx = () => parseFloat((api.container.firstElementChild as HTMLElement).style.minHeight) || 0;
    const pinned = () => Math.abs(api.container.scrollHeight - api.container.clientHeight - api.container.scrollTop) <= 1;
    const followTop = position(followed());
    const shrinkFrames = await change({ below: 700, minPreview: false }, () => position(followed()));
    record('following live shrink holds transcript every frame', shrinkFrames.every(top => Math.abs(top - followTop) <= 1)
      && api.controller.snapshotRef.current.mode === 'following' && floorPx() > 0 && pinned(),
    { before: followTop, frames: shrinkFrames, floor: floorPx(), mode: api.controller.snapshotRef.current.mode });
    await change({ below: 800 });
    record('growth fills follow room without moving', Math.abs(position(followed()) - followTop) <= 1 && pinned(), { before: followTop, after: position(followed()), floor: floorPx() });
    await change({ below: 1000 });
    record('growth past follow room resumes following', Math.abs(position(followed()) - (followTop - 100)) <= 1 && floorPx() === 0 && pinned(), { expected: followTop - 100, after: position(followed()), floor: floorPx() });
    const capTop = position(followed());
    await change({ minPreview: true });
    await change({ below: 600, minPreview: false });
    record('follow room capped at half a viewport', Math.abs(position(followed()) - (capTop + 400 - 240)) <= 1 && pinned(), { expected: capTop + 160, after: position(followed()), floor: floorPx() });
    await change({ below: 1000 });
    const evictTop = position(followed());
    await change({ above: 600 });
    record('content removed above the anchor never becomes room', Math.abs(position(followed()) - evictTop) <= 1 && floorPx() === 0 && pinned(), { before: evictTop, after: position(followed()), floor: floorPx() });
    await change({ minPreview: true });
    await change({ below: 800, minPreview: false });
    const roomBefore = floorPx();
    api.controller.followBottom({ settle: true });
    await frames(8);
    record('completion/focus follow keeps follow room', roomBefore > 0 && Math.abs(floorPx() - roomBefore) <= 1 && pinned(), { before: roomBefore, after: floorPx() });
    const remainingRoom = () => Math.max(0, floorPx() - host.querySelector<HTMLElement>('[data-chat-natural-content]')!.offsetHeight);
    const roomBeforeEnd = remainingRoom();
    await change({ live: false });
    await new Promise(resolve => setTimeout(resolve, 2100));
    // Quiet settlement starts at 1.5s, before the 2s creation grace expires.
    // Existing room may already be draining (or gone); later shrink cannot add it back.
    const roomAfterGrace = remainingRoom();
    await change({ below: 780 }); // stays under the 240px cap
    const roomAfterEnd = remainingRoom();
    record('after the turn grace, room drains but cannot grow', roomBeforeEnd > 0
      && roomAfterEnd <= roomAfterGrace + 1 && roomAfterEnd <= roomBeforeEnd + 1 && pinned(),
    { before: roomBeforeEnd, afterGrace: roomAfterGrace, after: roomAfterEnd });

    // A floored wrapper changes margin collapsing. An uncontained trailing row
    // margin vanished while room existed: creating room dropped the transcript by
    // that margin and landing popped it back up — the settle "bounce".
    await mount(false, false, false, true);
    await change({ live: true, below: 900, minPreview: true });
    api.controller.unlockAndFollow({ settle: true });
    await frames(8);
    const marginTop = position(followed());
    const creation = await change({ below: 700, minPreview: false }, () => position(followed()));
    record('trailing row margin: room creation holds the transcript every frame', creation.every(top => Math.abs(top - marginTop) <= 1) && floorPx() > 0,
      { before: marginTop, frames: creation, floor: floorPx() });
    flushSync(() => api.set({ live: false }));
    const descent: number[] = [];
    const descentDeadline = performance.now() + 4500;
    while (floorPx() > 0 && performance.now() < descentDeadline) { await frames(1); descent.push(position(followed())); }
    for (let i = 0; i < 6; i++) { await frames(1); descent.push(position(followed())); }
    const rest = descent[descent.length - 1];
    record('trailing row margin: settled room lands without overshoot or rebound', floorPx() === 0 && pinned()
      && descent.every((top, i) => i === 0 || top >= descent[i - 1] - 0.5)
      && Math.max(...descent) <= rest + 0.5 && Math.abs(rest - (marginTop + 200)) <= 1, // 200px shrink, under the 240px cap
    { expectedRest: marginTop + 200, rest, max: Math.max(...descent), tail: descent.slice(-10), floor: floorPx() });

    await mount();
    api.controller.unlockAndFollow({ settle: true });
    await frames(8);
    const idleTop = position(followed());
    await change({ below: 700 });
    record('no live turn: shrink keeps the old bottom pin', floorPx() === 0 && pinned() && Math.abs(position(followed()) - (idleTop + 200)) <= 1, { before: idleTop, after: position(followed()), floor: floorPx() });

    // TASK-1114: text/virtualizer remeasurement is not a tool collapse.
    await mount();
    await change({ live: true, toolTail: false });
    await change({ below: 700 });
    record('text-only live shrink never creates follow room', floorPx() === 0 && pinned(), { floor: floorPx() });
    await change({ live: false, below: 600 });
    record('text-only completion grace never creates follow room', floorPx() === 0 && pinned(), { floor: floorPx() });

    await mount();
    await change({ live: true, textTail: 200 });
    await change({ textTail: 0 });
    record('text shrink with unchanged tools never creates follow room', floorPx() === 0 && pinned(), { floor: floorPx() });
    await change({ textTail: 200, minPreview: true });
    await change({ below: 850, textTail: 0, minPreview: false });
    const naturalBottom = host.querySelector<HTMLElement>('[data-chat-natural-content]')!.offsetHeight;
    record('mixed shrink reserves only the tool portion', Math.abs(floorPx() - naturalBottom - 50) <= 1 && pinned(), { floor: floorPx(), naturalBottom });

    await mount();
    await change({ live: true, minPreview: true, maskedTool: true });
    // The streaming height wrapper can hold its old size for 300ms even though
    // the tool inside has already collapsed. Its later settle must retain room.
    await change({ below: 700, textTail: 200, minPreview: false });
    record('tool shrink masked by a height wrapper creates no premature room', floorPx() === 0, { floor: floorPx() });
    await new Promise(resolve => setTimeout(resolve, 320));
    await change({ textTail: 0 });
    record('delayed layout shrink retains the earlier tool collapse', floorPx() === 2100 && pinned(), { floor: floorPx() });

    await mount(true, false, true);
    await change({ shortText: true, live: true, below: 0, toolTail: false });
    if (card().dataset.toolExpanded !== 'true') {
      card().querySelector<HTMLElement>('[role="button"]')!.click();
    }
    await new Promise(resolve => setTimeout(resolve, 350));
    await frames(8);
    api.controller.unlockAndFollow({ settle: true });
    await frames(8);
    // TASK-4483: a card the reader closes at the end of the chat keeps its header
    // where it was clicked. The room below lasts only until they scroll down.
    const expandedHeight = card().offsetHeight;
    const cardHead = () => position(card().querySelector('.tool-card-head')!);
    const clickedAt = cardHead();
    // StreamingHeightLock gives back the last of the height about 300ms later. Read
    // painted frames only: a bare rAF can land between that and the correction.
    const sampler = createLayoutFrameSampler();
    let headMoved = 0;
    card().querySelector<HTMLElement>('[role="button"]')!.click();
    for (const until = performance.now() + 700; performance.now() < until || floorPx() === 0;) {
      await sampler.next();
      headMoved = Math.max(headMoved, Math.abs(cardHead() - clickedAt));
      if (performance.now() > until + 5000) break;
    }
    sampler.dispose();
    record('manual tool collapse at the end holds its header', card().offsetHeight < expandedHeight
      && headMoved <= 1 && floorPx() > 0 && api.controller.snapshotRef.current.mode === 'locked',
    { expandedHeight, collapsedHeight: card().offsetHeight, clickedAt, headMoved, floor: floorPx(), mode: api.controller.snapshotRef.current.mode });
    api.container.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 2000 }));
    api.container.scrollTop = api.container.scrollHeight;
    await frames(8);
    record('scrolling down after a manual tool collapse drops the room and follows', floorPx() === 0 && pinned()
      && api.controller.snapshotRef.current.mode === 'following', { floor: floorPx(), mode: api.controller.snapshotRef.current.mode });

    // The pane/controller is reused across bots, even when cached rows have
    // the same keys and dimensions. Navigation must discard the old watermark.
    await mount();
    await change({ live: true, minPreview: true });
    await change({ below: 700, minPreview: false });
    record('bot-switch fixture starts with retained follow room', floorPx() > 0, { floor: floorPx() });
    const switchFrames = await change({ botId: 'scroll-fixture-b', live: false }, () => floorPx());
    record('switching bots clears follow room before paint and lands at natural bottom',
      switchFrames.every(floor => floor === 0) && pinned() && api.controller.snapshotRef.current.mode === 'following',
      { floors: switchFrames, top: api.container.scrollTop, mode: api.controller.snapshotRef.current.mode });
    await change({ below: 600 });
    record('previous bot live grace cannot create room in idle destination', floorPx() === 0 && pinned(), { floor: floorPx() });

    await lockAt(820);
    api.controller.noteUserScrollIntent({ deltaY: -120 });
    await change({ below: 0 }); // schedules a deferred locked correction
    await change({ botId: 'scroll-fixture-a', live: true, below: 900 });
    record('returning to a bot resets lock and active gesture', pinned() && floorPx() === 0 && api.controller.snapshotRef.current.mode === 'following', api.controller.snapshotRef.current);
    await new Promise(resolve => setTimeout(resolve, 450));
    await frames();
    record('old deferred correction cannot restore the previous bot anchor', pinned() && floorPx() === 0, { top: api.container.scrollTop, floor: floorPx() });
    const revisitedTop = position(followed());
    await change({ minPreview: true });
    await change({ below: 700, minPreview: false });
    record('watermark still holds subsequent Min preview collapse within the new bot', floorPx() > 0 && Math.abs(position(followed()) - revisitedTop) <= 1, { before: revisitedTop, after: position(followed()), floor: floorPx() });

    await change({ botId: 'scroll-fixture-c', live: false, present: false });
    await change({ present: true, below: 900 });
    record('history arriving after bot switch starts at natural bottom', pinned() && floorPx() === 0, api.controller.snapshotRef.current);
    api.controller.setScrollSuspended(true);
    api.container.scrollTop = 200;
    await change({ botId: 'scroll-fixture-d' });
    record('bot switch respects explicit anchor-navigation suspension', api.container.scrollTop === 200, { top: api.container.scrollTop });

    // TASK-2831: the ops strip unmounts and remounts in one frame, so the
    // transcript's top padding drops and returns before the next ResizeObserver
    // check. The browser clamps scrollTop in between; nothing resized.
    await mount();
    const padded = host.querySelector('[data-chat-natural-content]') as HTMLElement;
    padded.style.paddingTop = '32px';
    api.controller.unlockAndFollow({ settle: true });
    await frames(8);
    const atBottom = () => Math.abs(api.container.scrollHeight - api.container.clientHeight - api.container.scrollTop) <= 1;
    padded.style.paddingTop = '0px';
    void api.container.scrollTop; // forced layout clamps scrollTop by 32px
    padded.style.paddingTop = '32px';
    await frames(4);
    record('padding that drops and returns within a frame re-pins a following bottom',
      atBottom() && api.controller.snapshotRef.current.mode === 'following',
      { gap: api.container.scrollHeight - api.container.clientHeight - api.container.scrollTop, mode: api.controller.snapshotRef.current.mode });

    await mount(false, true);
    await change({ present: true });
    await lockAt(820);
    const natural = host.querySelector('[data-chat-natural-content]') as HTMLElement;
    const oldTop = position(reader());
    // Native async layout, no React commit or container resize. The parent floor
    // hides this change from an observer attached only to the initial children.
    await change({ below: 0 });
    (natural.firstElementChild as HTMLElement).style.height = '1000px';
    await frames(8);
    record('late-mounted natural content remains observed', Math.abs(position(reader()) - oldTop) <= 1, { before: oldTop, after: position(reader()) });
    record('layout corrections do not emit ResizeObserver loop errors', resizeErrors.length === 0, resizeErrors);
  } finally {
    window.removeEventListener('error', onError);
    flushSync(() => root.unmount());
    host.remove();
  }
  return { width, passed: results.filter(r => r.ok).length, total: results.length, results };
}
