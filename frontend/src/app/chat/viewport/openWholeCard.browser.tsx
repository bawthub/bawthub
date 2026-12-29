// TASK-4483: one click on a tool card at Min or Med shows all of it in the chat;
// the header stays where it was clicked, stays in reach while the card is on
// screen, and closes the card from its last line without moving.
// Isolated fixture: real cards and scroll lock; no bot turns or writes.
// const m = await import('/src/app/chat/viewport/openWholeCard.browser.tsx')
// await m.verifyOpenWholeCard(); await m.measureLongResult(5000); await m.showCards('minimal', 'Bash')
import React, { useLayoutEffect, useMemo, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useVirtualizer } from '@tanstack/react-virtual';
import ClaudeToolCallCard from '../ClaudeToolCallCard';
import { ToolCardExpansionMemory } from '../ToolCardExpansionMemory';
import { ChildToolCallsContext } from '../toolMeta';
import type { ToolCardDensity } from '../toolCardDensity';
import type { ToolActivityCall } from '../activity/agentActivity';
import { useChatScrollLock } from './useChatScrollLock';
import { NATURAL_CONTENT_STYLE } from './contentFloor';
import { createLayoutFrameSampler } from './layoutFrame.browser';
import { configureChatVirtualizer } from './configureChatVirtualizer';
import { useSameFrameRowResize } from './sameFrameRowResize';
import { TranscriptTopBars, virtualRowStyle } from './transcriptRows';
import { useBottomStack } from './useBottomStack';

const lines = (count: number, text = 'of a synthetic file, long enough to wrap on a phone but not on a wide screen') =>
  Array.from({ length: count }, (_, i) => `line ${i + 1} ${text}`).join('\n');
const call = (id: string, name: string, args: Record<string, unknown>, result: unknown): ToolActivityCall => ({
  key: id, toolUseId: id, callId: id, turnId: 'open-turn', messageId: 'open', createdAt: '2026-11-01T15:00:00Z',
  index: 1, iteration: 1, name, arguments: args, result, status: 'completed',
});
const child = (index: number): ToolActivityCall => ({ ...call(`kid${index}`, index % 2 ? 'Read' : 'Bash',
  index % 2 ? { file_path: `/fixture/kid${index}.ts` } : { command: `echo ${index}` }, lines(3)), parentToolUseId: 'Agent' });
const CARDS: Record<string, ToolActivityCall> = {
  Bash: call('Bash', 'Bash', { command: `cat <<'EOF'\n${lines(40)}\nEOF`, description: 'Print the notes' }, lines(60)),
  Read: call('Read', 'Read', { file_path: '/fixture/notes.ts' }, lines(90).split('\n').map((line, i) => `${i + 1}\t${line}`).join('\n')),
  Edit: call('Edit', 'Edit', { file_path: '/fixture/notes.ts', old_string: lines(4), new_string: lines(70) }, 'Done'),
  Result: call('Result', 'mcp__example__records_list', { limit: 40 },
    JSON.stringify({ items: Array.from({ length: 40 }, (_, i) => ({ id: i, label: `row ${i}`, note: lines(3) })) })),
  Agent: call('Agent', 'Agent', { description: 'Check the notes', subagent_type: 'general-purpose', prompt: lines(30) }, lines(50)),
  Short: call('Short', 'Bash', { command: 'git status' }, 'clean'),
};
const KIDS = new Map([['Agent', Array.from({ length: 24 }, (_, i) => child(i))]]);

/** The bars over the top of the chat: a 30px menu, a 24px event row and an 8px strip. */
const BARS = 62;

function Fixture({ target, density, lock, dock, height }: { target: ToolActivityCall; density: ToolCardDensity; lock: boolean; dock: boolean; height: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const stack = useRef<HTMLDivElement>(null);
  useBottomStack(stack);
  const controller = useChatScrollLock({ scrollContainerRef: ref, liveTurn: false });
  const keys = lock ? ['before', 'open', 'after'] : ['before', 'open'];
  const resize = useSameFrameRowResize(false);
  // eslint-disable-next-line react-hooks/incompatible-library -- the chat's own virtualizer, as in MessageList
  const rows = useVirtualizer({
    count: keys.length, measureElement: resize.measureElement, onChange: resize.onChange, getScrollElement: () => ref.current, getItemKey: (i) => keys[i],
    estimateSize: (i) => i === 1 ? 40 : 1200, overscan: 16, initialRect: { width: window.innerWidth, height },
  });
  configureChatVirtualizer(rows);
  const total = rows.getTotalSize();
  useLayoutEffect(() => { controller.restoreLockedAnchor(); }, [controller, total]);
  useLayoutEffect(() => {
    const el = ref.current!;
    el.scrollTop = el.scrollHeight;
    if (!lock) return;
    const card = el.querySelector<HTMLElement>('[data-target] .tool-card')!;
    el.scrollTop += card.getBoundingClientRect().top - el.getBoundingClientRect().top - height / 2;
    controller.lock();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- set the reader's place once
  }, []);
  const filler = useMemo(() => (from: number, count: number) => Array.from({ length: count }, (_, i) => (
    <div key={from + i} data-msg-id={`h${from + i}`} data-scroll-anchor={`h${from + i}`} style={{ height: 100 }}>Message {from + i}</div>)), []);
  return <div className="chat-history-pane" style={{ height, display: 'flex', flexDirection: 'column' }}><div ref={ref} className="chat-transcript" data-fixture-scroller data-mode={controller.mode} onScroll={controller.handleScroll} onWheelCapture={controller.noteUserScrollIntent}
    style={{ flex: '1 1 0', minHeight: 0, overflowY: 'auto', overflowAnchor: 'none', position: 'relative', paddingTop: 8,
      '--app-nav-height': '30px', '--event-row-offset': '24px', '--chat-strip-offset': '8px' } as React.CSSProperties}>
    <div style={{ position: 'relative' }}><TranscriptTopBars /><div data-chat-natural-content style={NATURAL_CONTENT_STYLE}>
      <div className="chat-transcript-rows" style={{ position: 'relative', height: total }}>
        {rows.getVirtualItems().map((row) => <div key={row.key} data-index={row.index} data-virtual-size={row.size} ref={rows.measureElement}
          data-msg-id={String(row.key)} data-msg-key={String(row.key)} style={virtualRowStyle(row.start)}>
          {row.key === 'open' ? <div data-target style={{ padding: '0 12px' }}>
            <ClaudeToolCallCard call={target} defaultExpanded={false} groupViewLevel={density} />
          </div> : filler(row.key === 'before' ? 0 : 20, 12)}
        </div>)}
      </div>
    </div></div>
  </div>
    {/* The changed-files strip, and the history bar that takes its place. */}
    <div ref={stack} style={{ flexShrink: 0, position: 'relative' }}>
      {controller.mode === 'locked' ? <div data-chat-navigator style={{ height: 47 }} /> : dock && <div data-changed-files-dock style={{ height: 47 }} />}
      <div style={{ height: 60 }} />
    </div>
  </div>;
}

function mount(target: ToolActivityCall, density: ToolCardDensity, lock: boolean, dock = false, width = window.innerWidth) {
  const host = document.createElement('div');
  host.dataset.openCardFixture = '';
  host.style.cssText = `position:fixed;inset:0 auto auto 0;width:${width}px;z-index:2147483647;background:#0f172a;color:white;`;
  document.body.append(host);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const root = createRoot(host);
  flushSync(() => root.render(<MemoryRouter><QueryClientProvider client={client}><ToolCardExpansionMemory>
    <ChildToolCallsContext.Provider value={KIDS}>
      <Fixture target={target} density={density} lock={lock} dock={dock} height={window.innerHeight} />
    </ChildToolCallsContext.Provider></ToolCardExpansionMemory></QueryClientProvider></MemoryRouter>));
  const scroller = host.querySelector<HTMLElement>('[data-fixture-scroller]')!;
  const card = () => host.querySelector<HTMLElement>('[data-target] .tool-card')!;
  const head = () => card().querySelector<HTMLElement>(':scope > .tool-card-head')!;
  return { host, scroller, card, head, unmount: () => { flushSync(() => root.unmount()); client.clear(); host.remove(); } };
}

/** Everything in the card that hides part of its own text. Nested cards keep their own density. */
function clipped(card: HTMLElement): string[] {
  const out: string[] = [];
  for (const el of card.querySelectorAll<HTMLElement>('.tool-card-body *, .tool-card-body')) {
    if (el.closest('.tool-card') !== card || !el.clientHeight || el.closest('.tool-card-head')) continue;
    const { overflowY, webkitLineClamp } = getComputedStyle(el);
    if (el.scrollHeight > el.clientHeight + 2 && (overflowY !== 'visible' || webkitLineClamp !== 'none')) {
      out.push(`${el.tagName}.${String(el.className).slice(0, 80)} ${el.clientHeight}/${el.scrollHeight}`);
    }
    if (/auto|scroll/.test(getComputedStyle(el).overflowX) && el.scrollWidth > el.clientWidth + 2) {
      out.push(`sideways ${el.tagName}.${String(el.className).slice(0, 80)} ${el.clientWidth}/${el.scrollWidth}`);
    }
    if (el.tagName === 'BUTTON' && /show (all|\d+)|more/i.test(el.textContent ?? '')) out.push(`button ${el.textContent}`);
  }
  return out;
}

async function scenario(name: string, density: ToolCardDensity, lock: boolean, dock: boolean) {
  const ui = mount(CARDS[name], density, lock, dock);
  const sampler = createLayoutFrameSampler();
  const frames = async (count = 6) => { for (let i = 0; i < count; i++) await sampler.next(); };
  const headTop = () => ui.head().getBoundingClientRect().top - ui.scroller.getBoundingClientRect().top;
  /** TASK-4618: an iPhone keyboard slides the bars off the visible chat, or covers
   *  its foot and leaves them there. The header follows them; the text stays. */
  const underKeyboard = async () => {
    const last = () => ui.card().getBoundingClientRect().bottom;
    const bottom = last();
    const cases: [string, Record<string, string>, number][] = [
      ['slid away', { '--shell-top': '330px', '--app-content-top-inset': '30px' }, 0],
      ['partly slid', { '--shell-top': '20px', '--app-content-top-inset': '0px' }, BARS - 20],
      ['covered foot', { '--app-content-top-inset': '0px' }, BARS],
      ['clipped edge', { '--shell-top': '330px', '--bot-strip-edge': '40px' }, 40],
      ['closed', {}, BARS],
    ];
    const seen = [];
    for (const [state, vars, want] of cases) {
      for (const [key, value] of Object.entries(vars)) ui.scroller.style.setProperty(key, value);
      await frames();
      const top = headTop(), moved = last() - bottom;
      for (const key of Object.keys(vars)) ui.scroller.style.removeProperty(key);
      seen.push({ state, top, want, moved, ok: Math.abs(top - want) <= 1 && Math.abs(moved) < 1 });
    }
    await frames();
    return seen;
  };
  /** Click the header and return the furthest it moves in any painted frame. */
  const click = async () => {
    const from = headTop(); let moved = 0;
    ui.head().click();
    for (let i = 0; i < 30; i++) { await sampler.next(); moved = Math.max(moved, Math.abs(headTop() - from)); }
    return moved;
  };
  try {
    await frames(10);
    const before = ui.card().offsetHeight;
    // Opened and closed again without reading on: the end of the chat is followed as before.
    await click(); await click();
    const followsAgain = lock || ui.scroller.dataset.mode === 'following';
    const openMoved = await click();
    const open = ui.card().offsetHeight;
    const hidden = clipped(ui.card());
    // Read to the last line, then close from there.
    ui.scroller.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 100 }));
    // At the end of the chat the scroll arrives after the 400ms gesture window, as
    // from a long flick or a busy phone. It must not be undone.
    if (!lock) await new Promise((resolve) => setTimeout(resolve, 450));
    const box = () => ui.card().getBoundingClientRect();
    ui.scroller.scrollTop += box().bottom - ui.scroller.getBoundingClientRect().bottom;
    await frames();
    const tall = open > ui.scroller.clientHeight + 100;
    const stuck = headTop();
    const keyboard = name === 'Bash' ? await underKeyboard() : [];
    const closeMoved = await click();
    const after = ui.card().offsetHeight;
    const checks = {
      opens: name === 'Short' || open > before + 40,
      nothingClipped: hidden.length === 0,
      openHeld: openMoved < 1,
      headerInReach: !tall || Math.abs(stuck - BARS) <= 1,
      headerFollowsBars: keyboard.every((state) => state.ok),
      closeHeld: closeMoved < 1,
      restored: after === before,
      followsAgain,
    };
    return { name, density, lock, dock, ok: Object.values(checks).every(Boolean), checks, before, open, after, openMoved, closeMoved, stuck, keyboard, hidden };
  } finally { sampler.dispose(); ui.unmount(); }
}

export async function verifyOpenWholeCard(names = Object.keys(CARDS)) {
  const results: Awaited<ReturnType<typeof scenario>>[] = [];
  for (const density of ['minimal', 'preview'] as const) for (const [lock, dock] of [[false, false], [false, true], [true, false]]) {
    for (const name of names) results.push(await scenario(name, density, lock, dock));
  }
  return { ok: results.every((result) => result.ok), width: window.innerWidth, results };
}

/** How long opening, scrolling past and closing a very long result takes. */
export async function measureLongResult(count = 5000, name: 'Bash' | 'Read' | 'Edit' | 'Result' = 'Bash') {
  const text = lines(count);
  const target = name === 'Bash' ? call('long', 'Bash', { command: 'cat big.log' }, text)
    : name === 'Read' ? call('long', 'Read', { file_path: '/fixture/big.ts' }, text.split('\n').map((line, i) => `${i + 1}\t${line}`).join('\n'))
    : name === 'Edit' ? call('long', 'Edit', { file_path: '/fixture/big.ts', old_string: 'a', new_string: text }, 'Done')
    : call('long', 'mcp__example__records_list', {}, JSON.stringify({ items: Array.from({ length: count }, (_, i) => ({ id: i, label: `row ${i}` })) }));
  const ui = mount(target, 'minimal', true);
  const painted = () => new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
  const timed = async (act: () => void) => { const start = performance.now(); act(); await painted(); return Math.round(performance.now() - start); };
  try {
    await painted(); await painted();
    const openMs = await timed(() => ui.head().click());
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const height = ui.card().offsetHeight; let worstScrollMs = 0;
    for (let i = 0; i < 30; i++) worstScrollMs = Math.max(worstScrollMs, await timed(() => { ui.scroller.scrollTop += 900; }));
    const closeMs = await timed(() => ui.head().click());
    return { name, count, chars: text.length, height, nodes: ui.host.querySelectorAll('*').length, openMs, worstScrollMs, closeMs };
  } finally { ui.unmount(); }
}

/** Leave one card on screen for a screenshot. */
export function showCards(density: ToolCardDensity, name: string) {
  document.querySelectorAll('[data-open-card-fixture]').forEach((el) => el.remove());
  const ui = mount(CARDS[name], density, true);
  return { open: () => ui.head().click(), bottom: () => {
    ui.scroller.scrollTop += ui.card().getBoundingClientRect().bottom - ui.scroller.getBoundingClientRect().bottom + 60;
  } };
}
