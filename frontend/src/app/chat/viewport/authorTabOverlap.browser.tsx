// TASK-4259: a reply's author tab slightly overlaps the bubble straight after it, in
// every thinking mode, and a rail whose thoughts draw nothing takes no room. A
// thought that tucks away takes the rail with it without dropping the transcript.
// Isolated fixture: the real reply and scroll lock; no bot turns or writes.
// await (await import('/src/app/chat/viewport/authorTabOverlap.browser.tsx')).verifyAuthorTabOverlap()
import React, { useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AssistantTurn } from '../AssistantTurn';
import { ToolCardExpansionMemory } from '../ToolCardExpansionMemory';
import { StreamingHeightLock } from '../StreamingHeightLock';
import { derivePalette } from '../botColors';
import type { ToolActivityCall } from '../activity/agentActivity';
import type { MessageAuthor } from '../messageAuthor';
import { REASONING_WINDOW_MODE_KEY, type ReasoningWindowMode } from '../reasoning/reasoningWindowMode';
import { PreferencesContext, usePreferences } from '@/lib/preferences';
import { useChatScrollLock } from './useChatScrollLock';
import { NATURAL_CONTENT_STYLE } from './contentFloor';
import { createLayoutFrameSampler } from './layoutFrame.browser';

const author: MessageAuthor = {
  entityType: 'bot', entityId: 'fixture', status: 'canonical', displayName: 'Fixture', color: '#888',
  avatar: null, avatarRender: null, presentationResolved: true,
};
const palette = derivePalette('#38bdf8');
const THOUGHT = 'The hallway sensor fired twice, so the rule ran early.';
const call: ToolActivityCall = {
  key: 'c0', toolUseId: 'c0', callId: 'c0', turnId: 'tab-turn', messageId: 'tab', createdAt: '2026-11-01T15:00:00Z',
  index: 0, iteration: 1, name: 'Read', arguments: { file_path: '/fixture/0.ts' }, result: 'ok', status: 'completed', textOffset: 0,
};
type View = { content: string; reasoning?: string; calls?: ToolActivityCall[]; streaming?: boolean };
type Api = { container: HTMLDivElement; show: (view: View) => void };

function Fixture({ mode, first, turn, expose }: { mode: ReasoningWindowMode; first: View; turn: string; expose: (api: Api) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [view, show] = useState(first);
  const base = usePreferences();
  const controller = useChatScrollLock({ scrollContainerRef: ref, liveTurn: !!view.streaming });
  useLayoutEffect(() => { expose({ container: ref.current!, show }); controller.restoreLockedAnchor(); }, [expose, controller]);
  const get = <T,>(key: string, fallback: T) => (key === REASONING_WINDOW_MODE_KEY ? mode as T : base.get(key, fallback));
  const prefs = { ...base, get };
  return <PreferencesContext.Provider value={prefs}>
    <div ref={ref} className="@container/messages" onScroll={controller.handleScroll} style={{ height: 700, overflowY: 'auto', overflowAnchor: 'none', position: 'relative' }}>
      <div><div data-chat-natural-content style={NATURAL_CONTENT_STYLE}>
        {Array.from({ length: 15 }, (_, i) => <div key={i} data-msg-id={`h${i}`} data-scroll-anchor={`h${i}`} style={{ height: 100 }}>History {i}</div>)}
        <div data-msg-id="live" data-msg-key="live"><StreamingHeightLock active={!!view.streaming}>
          <AssistantTurn scrollKey={`live:${turn}`} content={view.content} reasoning={view.reasoning} calls={view.calls ?? []} streaming={!!view.streaming}
            showTyping botId="fixture" author={author} palette={palette} />
        </StreamingHeightLock></div>
      </div></div>
    </div>
  </PreferencesContext.Provider>;
}

let turns = 0;
async function mounted<T>(width: number, mode: ReasoningWindowMode, first: View, run: (api: Api, wait: (ms: number, each?: () => void) => Promise<void>) => Promise<T>): Promise<T> {
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;inset:0 auto auto 0;width:${width}px;z-index:2147483647;background:#0f172a;color:white;`;
  document.body.append(host);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const root = createRoot(host);
  let api!: Api;
  flushSync(() => root.render(<QueryClientProvider client={client}><ToolCardExpansionMemory>
    <Fixture mode={mode} first={first} turn={`tab-${turns++}`} expose={value => { api = value; }} /></ToolCardExpansionMemory></QueryClientProvider>));
  const sampler = createLayoutFrameSampler();
  try {
    return await run(api, async (ms, each) => {
      const end = performance.now() + ms;
      do { await sampler.next(); each?.(); } while (performance.now() < end);
    });
  } finally { sampler.dispose(); flushSync(() => root.unmount()); client.clear(); host.remove(); }
}

/** How far the tab reaches over the first bubble, and whether it stays off its text. */
function overlap(container: HTMLElement) {
  const tab = container.querySelector('.chat-author-tab')!.getBoundingClientRect();
  const bubble = container.querySelector<HTMLElement>('[data-assistant-bubble]')!;
  const range = document.createRange(); range.selectNodeContents(bubble);
  const text = [...range.getClientRects()].filter(rect => rect.height > 0 && rect.top > bubble.getBoundingClientRect().top + 1)[0];
  return { px: tab.bottom - bubble.getBoundingClientRect().top, clear: !text || text.top + 2 >= tab.bottom };
}

export async function verifyAuthorTabOverlap() {
  const results = [];
  // A phone or narrow pane, and a wide chat with the avatar column.
  for (const width of [390, 900]) {
    const bare = await mounted(width, 'auto', { content: 'ok' }, async (api, wait) => { await wait(150); return overlap(api.container); });
    const empty: Record<string, number> = {};
    const visible: Record<string, number> = {};
    let clear = bare.clear;
    const cases: Array<[string, ReasoningWindowMode, View]> = [
      ['pop', 'popout', { content: 'ok', reasoning: THOUGHT }],
      ['pop live', 'popout', { content: '', reasoning: THOUGHT, streaming: true }],
      ['min', 'min', { content: 'ok', reasoning: THOUGHT }],
      ['hidden', 'hidden', { content: 'ok', reasoning: THOUGHT }],
      ['auto wordless', 'auto', { content: 'ok', reasoning: '1.' }],
    ];
    for (const [name, mode, view] of cases) {
      const at = await mounted(width, mode, view, async (api, wait) => { await wait(150); return overlap(api.container); });
      empty[name] = at.px; clear &&= at.clear;
    }
    for (const [name, mode, view] of [
      ['auto', 'auto', { content: 'ok', reasoning: THOUGHT }],
      ['show', 'show', { content: 'ok', reasoning: THOUGHT }],
      ['cards in pop', 'popout', { content: 'ok', reasoning: THOUGHT, calls: [call] }],
    ] as Array<[string, ReasoningWindowMode, View]>) {
      visible[name] = (await mounted(width, mode, view, async (api, wait) => { await wait(150); return overlap(api.container); })).px;
    }
    // Min: the card shows while it is written, then tucks away with the reply following.
    const tuck = await mounted(width, 'min', { content: '', reasoning: THOUGHT, streaming: true }, async (api, wait) => {
      await wait(400);
      const reader = () => api.container.querySelector('[data-msg-id="h14"]')!.getBoundingClientRect().top;
      const shown = -overlap(api.container).px;
      let last = reader(); let dropped = 0;
      const watch = () => { const at = reader(); dropped = Math.max(dropped, at - last); last = at; };
      flushSync(() => api.show({ content: 'The kitchen light is back on its schedule.', reasoning: THOUGHT }));
      // Past the card's reading time (10 s) and the room's first settling.
      await wait(11_000, watch);
      return { shown, dropped, px: overlap(api.container).px };
    });
    const checks = {
      overlapsBubble: bare.px >= 3 && bare.px <= 9,
      emptyRailTakesNoRoom: Object.values(empty).every(px => Math.abs(px - bare.px) <= 0.5),
      textClear: clear,
      visibleWorkKeepsItsGap: Object.values(visible).every(px => px < -15),
      tuckedThoughtTakesItsRail: tuck.shown > 15 && Math.abs(tuck.px - bare.px) <= 0.5,
      tuckDropsNothing: tuck.dropped <= 1,
    };
    results.push({ width, ok: Object.values(checks).every(Boolean), checks, bare, empty, visible, tuck });
  }
  return { ok: results.every(result => result.ok), results };
}
