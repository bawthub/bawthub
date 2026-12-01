// Dev-only, isolated DOM fixture; no bot turns, preferences or backend writes.
// await (await import('/src/app/chat/viewport/pendingToolPreview.browser.tsx')).runPendingToolPreviewBrowserTests(900)
import React, { useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ClaudeToolCallCard from '../ClaudeToolCallCard';
import AgentActivityRow from '../AgentActivityRow';
import { ToolCardExpansionMemory } from '../ToolCardExpansionMemory';
import type { ToolActivityCall } from '../activity/agentActivity';
import { useChatScrollLock } from './useChatScrollLock';
import { NATURAL_CONTENT_STYLE } from './contentFloor';
import { PENDING_TOOL_PREVIEW_DELAY_MS } from '../useDelayedToolPreview';

const frames = async (count = 4) => {
  for (let i = 0; i < count; i++) await new Promise(requestAnimationFrame);
};
const call: ToolActivityCall = {
  key: 'preview-fixture', toolUseId: 'preview-fixture', turnId: 'preview-fixture',
  messageId: 'preview-fixture', createdAt: '2026-10-13T00:00:00Z', index: 1, iteration: 1,
  name: 'Bash', arguments: { command: 'Read-only preview fixture' }, status: 'pending',
  result: Array.from({ length: 40 }, (_, i) => `Output line ${i}`).join('\n'),
};
type Controller = ReturnType<typeof useChatScrollLock>;
type Api = {
  controller: Controller; container: HTMLDivElement;
  setStatus: (status: ToolActivityCall['status']) => void; setError: (error: boolean) => void;
  setLiveTurn: (live: boolean) => void;
};

function Fixture({ generic, tailTool = false, expose }: { generic: boolean; tailTool?: boolean; expose: (api: Api) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [liveTurn, setLiveTurn] = useState(tailTool);
  const controller = useChatScrollLock({ scrollContainerRef: ref, liveTurn });
  const [status, setStatus] = useState<ToolActivityCall['status']>('pending');
  const [error, setError] = useState(false);
  useLayoutEffect(() => {
    expose({ controller, container: ref.current!, setStatus, setError, setLiveTurn });
    controller.restoreLockedAnchor();
  }, [controller, expose]);
  const current = { ...call, status, error, name: generic ? 'legacy_custom' : 'Bash' };
  return <div ref={ref} onScroll={controller.handleScroll} onWheelCapture={controller.noteUserScrollIntent}
    style={{ height: 480, overflowY: 'auto', overflowAnchor: 'none', position: 'relative' }}>
    <div><div data-chat-natural-content style={NATURAL_CONTENT_STYLE}>
      <div style={{ height: 700 }} />
      <div data-scroll-anchor="before" style={{ height: 300 }}>Reading above the tool</div>
      <div data-msg-id="tool-row">
        {generic
          ? <AgentActivityRow messageId="preview-fixture" calls={[current]} defaultCollapsed={false} />
          : <ClaudeToolCallCard call={current} defaultExpanded={false} groupViewLevel="minimal" />}
      </div>
      {!tailTool && <>
        <div data-scroll-anchor="after" style={{ height: 500 }}>Reading below the tool</div>
        <div style={{ height: 700 }} />
      </>}
    </div></div>
  </div>;
}

export async function runPendingToolPreviewBrowserTests(width = 900) {
  const results: { name: string; ok: boolean; detail: unknown }[] = [];
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;top:0;left:0;width:${width}px;z-index:2147483647;background:#111;color:white;`;
  document.body.append(host);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  let root = createRoot(host);
  let api!: Api;
  const position = (el: Element) => el.getBoundingClientRect().top - api.container.getBoundingClientRect().top;
  const card = () => host.querySelector<HTMLElement>('[data-tool-expanded]')!;
  const height = () => card().getBoundingClientRect().height;
  const record = (name: string, ok: boolean, detail: unknown = null) => results.push({ name, ok, detail });
  const setStatus = async (status: ToolActivityCall['status'], sample?: () => number) => {
    flushSync(() => api.setStatus(status));
    const values = sample ? [sample()] : [];
    const deadline = performance.now() + (status === 'pending' ? PENDING_TOOL_PREVIEW_DELAY_MS + 100 : 0);
    for (let i = 0; i < 12 || performance.now() < deadline; i++) {
      await frames(1);
      if (sample) values.push(sample());
    }
    return values;
  };
  const lockAt = async (el: Element, offset = 40) => {
    api.controller.setScrollSuspended(true);
    api.container.scrollTop += position(el) - offset;
    await frames();
    api.controller.setScrollSuspended(false);
    api.controller.lock();
    await frames();
  };
  try {
    for (const generic of [false, true]) {
      flushSync(() => root.unmount());
      root = createRoot(host);
      flushSync(() => root.render(<QueryClientProvider client={client}><ToolCardExpansionMemory>
        <Fixture generic={generic} expose={value => { api = value; }} />
      </ToolCardExpansionMemory></QueryClientProvider>));
      await frames(4);
      const prefix = generic ? 'generic' : 'specialized';
      const initialHeight = height();
      await setStatus('completed');
      const compactHeight = height();
      record(`${prefix}: fast tools never open a preview`, Math.abs(initialHeight - compactHeight) <= 1);
      const lateHeights: number[] = [];
      const deadline = performance.now() + PENDING_TOOL_PREVIEW_DELAY_MS + 100;
      while (performance.now() < deadline) { await frames(1); lateHeights.push(height()); }
      record(`${prefix}: completion cancels the delayed reveal`, lateHeights.every(value => Math.abs(value - compactHeight) <= 1));
      flushSync(() => api.setStatus('pending'));
      const started = performance.now();
      const earlyHeights: number[] = [];
      while (performance.now() - started < PENDING_TOOL_PREVIEW_DELAY_MS - 100) {
        earlyHeights.push(height());
        await frames(1);
      }
      record(`${prefix}: pending tools remain Min before the one-second threshold`, earlyHeights.every(value => Math.abs(value - compactHeight) <= 1));
      await new Promise(resolve => setTimeout(resolve, 200));
      await frames(4);
      const previewHeight = height();
      const previewBody = card().querySelector<HTMLElement>('.tool-card-body')!;
      const input = previewBody.querySelector<HTMLElement>('[data-active-tool-preview] > pre');
      // Specialized active previews budget input lines, not the entire body:
      // Request/Response labels and accessible controls also take vertical room.
      const boundedPreview = generic ? previewHeight <= compactHeight + 110
        : !!input && getComputedStyle(input).webkitLineClamp === '4'
          && input.getBoundingClientRect().height <= 4 * parseFloat(getComputedStyle(input).lineHeight) + 1;
      record(`${prefix}: long-running Min uses bounded preview input`, previewHeight > compactHeight + 10 && boundedPreview,
        { previewHeight, compactHeight, inputHeight: input?.getBoundingClientRect().height });
      const previewStyle = getComputedStyle(previewBody);
      record(`${prefix}: auto-preview fades content without animating layout`,
        previewBody.classList.contains('tool-auto-preview') &&
        previewStyle.maxHeight === (generic ? '96px' : 'none') && previewStyle.transitionDuration === '0s' &&
        previewStyle.animationName === (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'none' : 'fade-in'));
      await setStatus('completed');
      record(`${prefix}: completed tool has no transient preview`, !card().querySelector('.tool-auto-preview'));
      await setStatus('pending');
      record(`${prefix}: remount-free pending promotion`, Math.abs(height() - previewHeight) <= 1);
      for (const anchor of ['before', 'after']) {
        const reader = host.querySelector(`[data-scroll-anchor="${anchor}"]`)!;
        // At 40px, the specialized Min card's short header is still visible
        // above the "after" reader. The controller rightly anchors that header,
        // not the reader. Move the after reader nearer the top so the card header
        // is fully clipped and this fixture actually selects the reader.
        await lockAt(reader, anchor === 'after' ? 16 : 40);
        if (anchor === 'after') {
          const header = card().querySelector<HTMLElement>('[aria-expanded]');
          record(`${prefix}: reader after is the first visible anchor`,
            !!header && header.getBoundingClientRect().bottom <= api.container.getBoundingClientRect().top + 0.5,
            { headerBottom: header?.getBoundingClientRect().bottom, containerTop: api.container.getBoundingClientRect().top });
        }
        const before = position(reader);
        for (const status of ['completed', 'pending', 'interrupted', 'pending'] as const) {
          const samples = await setStatus(status, () => position(reader));
          record(`${prefix}: ${status}, reader ${anchor} stays fixed every frame`,
            samples.every(value => Math.abs(value - before) <= 1) && api.controller.snapshotRef.current.mode === 'locked', { before, samples });
          if (status !== 'pending') record(`${prefix}: ${status} returns to Min`, Math.abs(height() - compactHeight) <= 1);
        }
      }
      await lockAt(card());
      const headerTop = position(card());
      const samples = await setStatus('completed', () => position(card()));
      record(`${prefix}: tool header stays fixed on completion`, samples.every(value => Math.abs(value - headerTop) <= 1), { headerTop, samples });
      api.controller.unlockAndFollow({ settle: true });
      await frames(12);
      for (const status of ['pending', 'completed'] as const) {
        await setStatus(status);
        record(`${prefix}: ${status} preview transition keeps bottom follow pinned`, Math.abs(api.container.scrollHeight - api.container.clientHeight - api.container.scrollTop) <= 1);
      }
      await setStatus('pending');
      const header = () => card().querySelector<HTMLElement>('[aria-expanded]')!;
      header().click();
      await frames();
      record(`${prefix}: manual open overrides automatic preview`, card().dataset.toolExpanded === 'true' && !card().querySelector('.tool-auto-preview'));
      await setStatus('completed');
      record(`${prefix}: manual open survives completion`, card().dataset.toolExpanded === 'true' && height() > previewHeight);
      header().click();
      await frames();
      await setStatus('pending');
      record(`${prefix}: manual collapse suppresses pending preview`, Math.abs(height() - compactHeight) <= 1);
      record(`${prefix}: no horizontal overflow`, api.container.scrollWidth <= api.container.clientWidth);
    }
    // Use real delayed Min cards at the visible tail, not a synthetic generic
    // height shrink. A live positive control proves this fixture can mint room;
    // the same completion after the real 2s grace must not mint any.
    for (const generic of [false, true]) {
      for (const afterGrace of [false, true]) {
        flushSync(() => root.unmount());
        root = createRoot(host);
        flushSync(() => root.render(<QueryClientProvider client={client}><ToolCardExpansionMemory>
          <Fixture generic={generic} tailTool expose={value => { api = value; }} />
        </ToolCardExpansionMemory></QueryClientProvider>));
        api.controller.unlockAndFollow({ settle: true });
        const compactHeight = height();
        await setStatus('pending'); // real one-second reveal, measured by RO
        const previewHeight = height();
        const floor = () => parseFloat((api.container.firstElementChild as HTMLElement).style.minHeight) || 0;
        const room = () => Math.max(0, floor() - host.querySelector<HTMLElement>('[data-chat-natural-content]')!.offsetHeight);
        const pinned = () => Math.abs(api.container.scrollHeight - api.container.clientHeight - api.container.scrollTop) <= 1;
        const prefix = `${generic ? 'generic' : 'specialized'}: ${afterGrace ? 'after grace' : 'live control'}`;
        record(`${prefix} measures a real delayed Min preview without room`,
          !!card().querySelector('.tool-auto-preview') && previewHeight > compactHeight + 10 && floor() === 0 && pinned(),
          { compactHeight, previewHeight, floor: floor() });
        if (afterGrace) {
          flushSync(() => api.setLiveTurn(false));
          await frames(); // run the live→idle effect before starting the clock
          const ended = performance.now();
          await new Promise(resolve => setTimeout(resolve, 2100));
          await frames();
          record(`${prefix} keeps the measured preview pending beyond 2s`,
            performance.now() - ended > 2000 && !!card().querySelector('.tool-auto-preview') && room() === 0,
            { elapsed: performance.now() - ended, room: room() });
        }
        const rooms = await setStatus('completed', room);
        record(`${prefix} completes back to compact Min`, !card().querySelector('.tool-card-body')
          && Math.abs(height() - compactHeight) <= 1, { compactHeight, completedHeight: height() });
        record(`${prefix} ${afterGrace ? 'cannot create new room' : 'reserves measured collapse room'}`,
          (afterGrace ? rooms.every(value => value <= 1) && floor() === 0 : room() > 10)
            && api.controller.snapshotRef.current.mode === 'following' && pinned(),
          { rooms, floor: floor(), room: room(), mode: api.controller.snapshotRef.current.mode });
      }
    }
    // A failed call keeps the opening it had while running (fresh memory, no override).
    for (const generic of [false, true]) {
      flushSync(() => root.unmount());
      root = createRoot(host);
      flushSync(() => root.render(<QueryClientProvider client={client}><ToolCardExpansionMemory>
        <Fixture generic={generic} expose={value => { api = value; }} />
      </ToolCardExpansionMemory></QueryClientProvider>));
      await frames(4);
      const prefix = generic ? 'generic' : 'specialized';
      const compactHeight = height();
      await setStatus('pending');
      record(`${prefix}: failure fixture previews while running`, !!card().querySelector('.tool-card-body'));
      flushSync(() => api.setError(true));
      await setStatus('completed');
      record(`${prefix}: failed tool stays open after completion`,
        !!card().querySelector('.tool-card-body') && height() > compactHeight + 10, { height: height(), compactHeight });
    }
    // A fast failure opens too, even though it finished before the delayed preview.
    for (const generic of [false, true]) {
      flushSync(() => root.unmount());
      root = createRoot(host);
      flushSync(() => root.render(<QueryClientProvider client={client}><ToolCardExpansionMemory>
        <Fixture generic={generic} expose={value => { api = value; }} />
      </ToolCardExpansionMemory></QueryClientProvider>));
      await frames(2);
      const prefix = generic ? 'generic' : 'specialized';
      const compactHeight = height();
      flushSync(() => api.setError(true));
      await setStatus('completed');
      record(`${prefix}: fast failure opens without a running preview`,
        !!card().querySelector('.tool-card-body') && height() > compactHeight + 10, { height: height(), compactHeight });
    }
  } finally {
    flushSync(() => root.unmount());
    client.clear();
    host.remove();
  }
  return { width, passed: results.filter(result => result.ok).length, total: results.length, results };
}
