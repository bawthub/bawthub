// Isolated mounted shared-layout regression; no bot turns or backend writes.
import React, { useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ClaudeToolCallCard from '../ClaudeToolCallCard';
import { ToolCardExpansionMemory } from '../ToolCardExpansionMemory';
import { StreamingHeightLock } from '../StreamingHeightLock';
import { GroupedToolCards } from '../GroupedToolCards';
import type { ToolActivityCall } from '../activity/agentActivity';
import type { ToolCardDensity } from '../toolCardDensity';
import { useChatScrollLock } from './useChatScrollLock';
import { NATURAL_CONTENT_STYLE } from './contentFloor';
import { createLayoutFrameSampler } from './layoutFrame.browser';
import { captureScrollAnchor } from './scrollAnchor';

const frames = async (n = 4) => { for (let i = 0; i < n; i++) await new Promise(requestAnimationFrame); };
const calls: ToolActivityCall[] = ['Bash', 'mcp__fixture__inspect', 'shell', 'Read', 'Read', 'tasks_get'].map((name, i) => ({
  key: `settlement-${i}`, toolUseId: `settlement-${i}`, turnId: 'settlement-fixture', messageId: 'fixture',
  createdAt: '2026-11-01T15:00:00Z', index: i + 1, iteration: 1, name,
  provider: name === 'shell' ? 'codex' : undefined,
  arguments: { command: 'Synthetic command\n'.repeat(8), file_path: '/fixture/sample.txt', query: 'Synthetic request' },
  result: 'Synthetic output line\n'.repeat(14), status: 'pending',
}));
type Controller = ReturnType<typeof useChatScrollLock>;
type Api = { controller: Controller; container: HTMLDivElement; update: (index: number, patch: Partial<ToolActivityCall>) => void;
  setActive: (active: boolean) => void; setDensity: (density: ToolCardDensity) => void; remove: (index: number) => void };
function Fixture({ density: initialDensity, locked, expose }: { density: ToolCardDensity; locked: boolean; expose: (api: Api) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(true);
  const [density, setDensity] = useState(initialDensity);
  const [current, setCalls] = useState(calls);
  const controller = useChatScrollLock({ scrollContainerRef: ref, liveTurn: active });
  useLayoutEffect(() => { expose({ controller, container: ref.current!, setActive, setDensity,
    update: (index, patch) => setCalls(prev => prev.map(call => call.index === index + 1 ? { ...call, ...patch } : call)),
    remove: index => setCalls(prev => prev.filter(call => call.index !== index + 1)),
  }); controller.restoreLockedAnchor(); }, [expose, controller]);
  return <div ref={ref} onScroll={controller.handleScroll} onWheelCapture={controller.noteUserScrollIntent}
    style={{ height: 700, overflowY: 'auto', overflowAnchor: 'none', position: 'relative' }}>
    <div><div data-chat-natural-content style={NATURAL_CONTENT_STYLE}>
      <div data-msg-id="history" style={{ height: 1500 }}>Existing history</div>
      <div data-msg-id="tools" data-msg-key="tools">
        <StreamingHeightLock active={active}><div>
          <GroupedToolCards items={current} getName={call => call.name} getKey={call => call.key} renderCard={call =>
            <ClaudeToolCallCard call={call} defaultExpanded={density === 'expanded'} groupViewLevel={density} />} />
        </div></StreamingHeightLock>
        <div data-scroll-anchor="settlement-reader" style={{ height: locked ? 900 : 60 }}>Persistent reading block</div>
      </div>
    </div></div>
  </div>;
}

export async function verifyToolSettlement(width = 1440, density: ToolCardDensity = 'preview', locked = false) {
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;inset:0 auto auto 0;width:${width}px;z-index:2147483647;background:#0f172a;color:white;`;
  document.body.append(host);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const root = createRoot(host);
  let api!: Api;
  let layoutFrames: ReturnType<typeof createLayoutFrameSampler> | undefined;
  flushSync(() => root.render(<QueryClientProvider client={client}><ToolCardExpansionMemory><Fixture density={density} locked={locked} expose={value => { api = value; }} /></ToolCardExpansionMemory></QueryClientProvider>));
  const card = (i: number) => host.querySelector<HTMLElement>(`[data-scroll-anchor="tool:settlement-${i}"]`)!;
  const floor = () => parseFloat((api.container.firstElementChild as HTMLElement).style.minHeight) || 0;
  const natural = () => host.querySelector<HTMLElement>('[data-chat-natural-content]')!.offsetHeight;
  const reader = () => host.querySelector<HTMLElement>('[data-scroll-anchor="settlement-reader"]')!;
  const traces: { phase: string; samples: ReturnType<typeof sample>[] }[] = [];
  const sample = () => ({ time: performance.now(), scrollTop: api.container.scrollTop, scrollHeight: api.container.scrollHeight,
    natural: natural(), floor: floor(), room: Math.max(0, floor() - natural()), mode: api.controller.snapshotRef.current.mode,
    gap: api.container.scrollHeight - api.container.clientHeight - api.container.scrollTop,
    readerTop: reader().getBoundingClientRect().top, tops: calls.map((_, i) => card(i)?.getBoundingClientRect().top ?? null),
    heights: calls.map((_, i) => card(i)?.offsetHeight ?? null), expanded: calls.map((_, i) => card(i)?.dataset.toolExpanded ?? null) });
  const trace = async (phase: string, mutate: () => void, duration = 600) => {
    const samples = [sample()];
    flushSync(mutate); samples.push(sample());
    const end = performance.now() + duration;
    // Sample after the rendering/ResizeObserver phase, not inside the rAF
    // callback before this frame's observers have corrected the geometry.
    do { await layoutFrames!.next(); samples.push(sample()); } while (performance.now() < end);
    traces.push({ phase, samples }); return samples;
  };
  try {
    await new Promise(resolve => setTimeout(resolve, 1200)); await frames(8);
    api.controller.unlockAndFollow({ settle: true }); await frames(8);
    // Above the changing tail: following readers should not be bounced down by
    // shrink and back up by regrowth. Locked readers read the persistent block.
    if (locked) {
      api.controller.setScrollSuspended(true);
      // Fully clip preceding expanded bodies as well as compact headers.
      // Leaving even 16px visible selects that tool, not the intended reader.
      // Round upward because scrollTop is integral but rects can be fractional.
      api.container.scrollTop = Math.ceil(api.container.scrollTop
        + reader().getBoundingClientRect().top - api.container.getBoundingClientRect().top);
      await frames(); api.controller.setScrollSuspended(false); api.controller.lock(); await frames();
    }
    layoutFrames = createLayoutFrameSampler();
    await layoutFrames.next();
    const initial = sample();
    const initialAnchor = captureScrollAnchor(api.container)?.content;
    if (locked && (initial.mode !== 'locked' || initialAnchor?.key !== 'settlement-reader')) {
      throw new Error(`Invalid locked-reader setup: ${initial.mode}/${initialAnchor?.key ?? 'no content anchor'}`);
    }
    // Native, Codex bare-MCP, MCP and provider-native cards use the SAME layout owner (one card, TASK-1984).
    const phases = [];
    for (const index of [4, 5, 1, 2]) {
      const samples = await trace(`complete-${index}`, () => api.update(index, { status: 'completed', result: 'Done' }));
      // Compare preceding card coordinates, not the changed/removed content.
      const before = samples[0];
      phases.push({ index, shrink: before.heights[index]! - samples.at(-1)!.heights[index]!,
        availableRoom: api.container.clientHeight / 2 - before.room,
        maxPrecedingDrop: Math.max(0, ...samples.slice(2).map(s => s.tops[0]! - before.tops[0]!)),
        maxReaderShift: Math.max(...samples.slice(2).map(s => Math.abs(s.readerTop - initial.readerTop))),
        pinned: samples.slice(2).every(s => Math.abs(s.gap) <= 1), room: samples.at(-1)!.room });
      // New growth should consume retained room before shifting the prefix.
      await trace(`grow-${index}`, () => api.update(index, { status: 'pending', result: calls[index].result }), 1200);
    }
    // Exercise nested disclosure shrink while live, not after grace has expired.
    const rawButton = () => [...card(0).querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === 'Raw')!;
    await trace('manual-open-raw', () => {
      if (card(0).dataset.toolExpanded !== 'true') card(0).querySelector<HTMLElement>('[aria-expanded]')!.click();
      rawButton().click();
    });
    const manualRaw = await trace('manual-close-raw', () => rawButton().click());
    const terminal = await trace('terminal-and-quiet', () => { api.update(4, { status: 'completed', result: 'Done' }); api.setActive(false); }, 4300);
    const settled = terminal.at(-1)!;
    // A manual Full→Min change and virtualized removal never earn credit.
    const manual = await trace('manual-density', () => api.setDensity('minimal'));
    await trace('removed-card', () => api.remove(5));
    return { width, density, locked, initial, initialAnchor: initialAnchor && { key: initialAnchor.key, offset: initialAnchor.offset }, phases, traces, checks: {
      automaticHold: locked || phases.filter(p => p.shrink > 1).every(p => p.maxPrecedingDrop <= Math.max(0, p.shrink - p.availableRoom) + 1),
      lockedReader: !locked || traces.every(t => t.samples.slice(2).every(s => Math.abs(s.readerTop - initial.readerTop) <= 1)),
      followingPinned: locked || traces.every(t => t.samples.slice(3).every(s => Math.abs(s.gap) <= 1)),
      roomBounded: traces.every(t => t.samples.slice(2).every(s => s.room <= api.container.clientHeight / 2 + 1 || locked)),
      settled: locked || settled.room <= 1,
      manualNoRoom: locked || manual.at(-1)!.room <= 1,
      manualDisclosureNoCredit: locked || manualRaw.slice(2).every(s => s.room <= manualRaw[0].room + 1),
      quietDescent: locked || terminal.filter(s => s.time > terminal[0].time + 800).every((s, i, samples) => i === 0 || s.room <= samples[i - 1].room + 0.5),
      fullPreserved: density !== 'expanded' || terminal.every(s => s.expanded.filter(v => v !== null).every(v => v === 'true')),
      noHorizontalOverflow: api.container.scrollWidth <= api.container.clientWidth,
    } };
  } finally { layoutFrames?.dispose(); flushSync(() => root.unmount()); client.clear(); host.remove(); }
}
