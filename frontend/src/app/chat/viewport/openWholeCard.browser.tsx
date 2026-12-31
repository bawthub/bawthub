// TASK-4483: one click on a tool card at Min or Med shows all of it in the chat;
// the header stays in reach while the card is on screen, and closes the card from
// its last line without moving. In history it stays where it was clicked; at the
// latest the chat keeps following, unless a finished card is too tall for that.
// Isolated fixture: real cards and scroll lock; no bot turns or writes.
// const m = await import('/src/app/chat/viewport/openWholeCard.browser.tsx')
// await m.verifyOpenWholeCard(); await m.measureLongResult(5000); await m.showCards('minimal', 'Bash')
import React, { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useVirtualizer } from '@tanstack/react-virtual';
import ClaudeToolCallCard from '../ClaudeToolCallCard';
import { StreamingHeightLock } from '../StreamingHeightLock';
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

/** A turn still running: `below` is what it has added under the card. */
interface Live { target?: ToolActivityCall; below: number }

function Fixture({ target, density, lock, dock, height, live }: { target: ToolActivityCall; density: ToolCardDensity; lock: boolean; dock: boolean; height: number; live?: Live }) {
  const ref = useRef<HTMLDivElement>(null);
  const stack = useRef<HTMLDivElement>(null);
  useBottomStack(stack);
  const controller = useChatScrollLock({ scrollContainerRef: ref, liveTurn: !!live });
  const keys = lock ? ['before', 'open', 'after'] : ['before', 'open'];
  const resize = useSameFrameRowResize(false);

  const rows = useVirtualizer({
    count: keys.length, measureElement: resize.measureElement, onChange: resize.onChange, getScrollElement: () => ref.current, getItemKey: (i) => keys[i],
    estimateSize: (i) => i === 1 ? 40 : 1200, overscan: 16, initialRect: { width: window.innerWidth, height },
  });
  configureChatVirtualizer(rows);
  const total = rows.getTotalSize();
  useLayoutEffect(() => { controller.restoreLockedAnchor(); }, [controller, total]);
  // ChatUI pins every frame of a running turn.
  const { pinIfFollowing } = controller;
  const running = !!live;
  useEffect(() => {
    if (!running) return;
    let id = requestAnimationFrame(function pin() { pinIfFollowing(); id = requestAnimationFrame(pin); });
    return () => cancelAnimationFrame(id);
  }, [running, pinIfFollowing]);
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
            <StreamingHeightLock active={!!live}><div>
              <ClaudeToolCallCard call={target} defaultExpanded={false} groupViewLevel={density} />
              {live && <div style={{ height: live.below, overflow: 'hidden' }}>More of the reply</div>}
            </div></StreamingHeightLock>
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

function mount(target: ToolActivityCall, density: ToolCardDensity, lock: boolean, dock = false, width = window.innerWidth, live?: Live) {
  const host = document.createElement('div');
  host.dataset.openCardFixture = '';
  host.style.cssText = `position:fixed;inset:0 auto auto 0;width:${width}px;z-index:2147483647;background:#0f172a;color:white;`;
  document.body.append(host);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const root = createRoot(host);
  const render = (now?: Live) => flushSync(() => root.render(<MemoryRouter><QueryClientProvider client={client}><ToolCardExpansionMemory>
    <ChildToolCallsContext.Provider value={KIDS}>
      <Fixture target={now?.target ?? target} density={density} lock={lock} dock={dock} height={window.innerHeight} live={now} />
    </ChildToolCallsContext.Provider></ToolCardExpansionMemory></QueryClientProvider></MemoryRouter>));
  render(live);
  const scroller = host.querySelector<HTMLElement>('[data-fixture-scroller]')!;
  const card = () => host.querySelector<HTMLElement>('[data-target] .tool-card')!;
  const head = () => card().querySelector<HTMLElement>(':scope > .tool-card-head')!;
  return { host, scroller, card, head, update: render, unmount: () => { flushSync(() => root.unmount()); client.clear(); host.remove(); } };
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
    const firstMoved = await click();
    const firstHeld = firstMoved < 1 || ui.scroller.dataset.mode === 'following';
    await click();
    const followsAgain = lock || ui.scroller.dataset.mode === 'following';
    const openMoved = await click();
    const open = ui.card().offsetHeight;
    const followsOpen = !lock && ui.scroller.dataset.mode === 'following' && headTop() >= BARS;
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
    // The jobs row is drawn 2px short of its box, so the stuck header reaches up under it.
    const reachesUp = getComputedStyle(ui.head()).boxShadow.includes('0px -2px');
    const keyboard = name === 'Bash' ? await underKeyboard() : [];
    const closeMoved = await click();
    const after = ui.card().offsetHeight;
    const checks = {
      opens: name === 'Short' || open > before + 40,
      nothingClipped: hidden.length === 0,
      // At the latest a card that fits moves up to show whole.
      openHeld: openMoved < 1 || followsOpen,
      headerInReach: !tall || Math.abs(stuck - BARS) <= 1,
      noGapAboveHeader: !tall || reachesUp,
      headerFollowsBars:keyboard.every((state) => state.ok),
      closeHeld: closeMoved < 1 || (followsOpen && ui.scroller.dataset.mode === 'following'),
      restored: after === before,
      firstHeld,
      followsAgain,
    };
    return { name, density, lock, dock, ok: Object.values(checks).every(Boolean), checks, before, open, after, openMoved, closeMoved, stuck, keyboard, hidden };
  } finally { sampler.dispose(); ui.unmount(); }
}

/**
 * A turn is running and the reader is at the latest. Opening its last card shows
 * the card whole above the composer and the chat goes on following, with no
 * history bar in any frame. Only a finished card too tall for the pane is held.
 */
async function atLatest(state: 'running' | 'running, tall' | 'finished' | 'finished, tall', density: ToolCardDensity) {
  const tall = state.endsWith('tall'), running = state.startsWith('running'), held = tall && !running;
  const command = `cat <<'EOF'\n${lines(tall ? 60 : 6, '')}\nEOF`;
  const done = call('Bash', 'Bash', { command, description: 'Print the notes' }, lines(tall ? 60 : 6, ''));
  const target: ToolActivityCall = running ? { ...done, status: 'pending', result: undefined } : done;
  const ui = mount(target, density, false, false, undefined, { below: 0 });
  const sampler = createLayoutFrameSampler();
  const view = () => ui.scroller.getBoundingClientRect();
  const headTop = () => ui.head().getBoundingClientRect().top - view().top;
  const follows = () => ui.scroller.dataset.mode === 'following'
    && Math.abs(ui.scroller.scrollHeight - ui.scroller.clientHeight - ui.scroller.scrollTop) <= 1;
  /** Follows in every painted frame while `act` settles. */
  const through = async (act: () => void) => {
    let all = true;
    act();
    for (let i = 0; i < 30; i++) { await sampler.next(); all &&= follows(); }
    return all;
  };
  try {
    for (let i = 0; i < 10; i++) await sampler.next();
    const start = follows(), closed = ui.card().offsetHeight, from = headTop();
    const openFollows = await through(() => ui.head().click());
    const box = ui.card().getBoundingClientRect();
    const checks: Record<string, boolean> = { start, opens: ui.card().offsetHeight > closed + 40 };
    if (held) {
      checks.headerHeld = Math.abs(headTop() - from) <= 1;
      checks.locked = ui.scroller.dataset.mode === 'locked';
      // Closed without reading on, while the running reply still guards its height.
      await through(() => ui.head().click());
      checks.closeFollows = follows();
    } else {
      checks.openFollows = openFollows;
      checks.lastLineShows = box.bottom <= view().bottom + 1;
      checks.wholeCardShows = tall || box.top - view().top >= BARS;
      // The turn goes on: the card finishes, then the reply runs on past it.
      if (running) checks.finishFollows = await through(() => ui.update({ target: done, below: 0 }));
      checks.replyFollows = await through(() => ui.update({ target: done, below: 300 }));
      checks.longReplyFollows = await through(() => ui.update({ target: done, below: 3000 }));
      checks.backFollows = await through(() => ui.update({ target: done, below: 0 }));
      if (!tall) {
        checks.closeFollows = await through(() => ui.head().click());
      }
    }
    return { name: `at the latest: ${state}`, density, ok: Object.values(checks).every(Boolean), checks, from, top: headTop() };
  } finally { sampler.dispose(); ui.unmount(); }
}

/**
 * The header leaves room only for what lies over its own pane: nothing in a
 * split's other panes or beside a page, and only the jobs row once the menu is
 * folded. A corner button in its way moves its contents aside, not the header.
 */
async function overOtherPanes() {
  const ui = mount(CARDS.Bash, 'minimal', true);
  const sampler = createLayoutFrameSampler();
  const frames = async (count = 8) => { for (let i = 0; i < count; i++) await sampler.next(); };
  const html = document.documentElement;
  const app = document.getElementById('root')!; // its own menus don't belong to this pane
  const pane = ui.host.firstElementChild as HTMLElement;
  const other = document.createElement('div');
  other.dataset.chatPane = 'other';
  const button = document.createElement('div');
  button.dataset.paneCornerControl = '';
  const headTop = () => ui.head().getBoundingClientRect().top - ui.scroller.getBoundingClientRect().top;
  const reset = () => {
    ui.host.className = '';
    delete ui.host.dataset.splitOrientation;
    delete pane.dataset.chatPane;
    html.removeAttribute('data-primary-nav-hidden');
    ui.scroller.style.removeProperty('--ops-strip-offset');
    other.remove(); button.remove();
  };
  const split = (orientation: string, first: boolean) => {
    ui.host.dataset.splitOrientation = orientation;
    pane.dataset.chatPane = 'this';
    if (first) pane.after(other); else pane.before(other);
  };
  /** A floating button near one end of the header. */
  const corner = (side: 'left' | 'right', width: number) => {
    button.style.cssText = `position:fixed;top:12px;height:44px;width:${width}px;z-index:2147483647;`
      + (side === 'left' ? 'left:12px' : `left:${window.innerWidth - 12 - width}px`);
    document.body.append(button);
  };
  const cases: [string, () => void, number][] = [
    ['beside a page', () => { ui.host.className = 'workspace-chat-pane'; }, 0],
    ['first column', () => split('columns', true), 0],
    ['last column', () => split('columns', false), BARS],
    ['top row', () => split('rows', true), BARS],
    ['lower row', () => split('rows', false), 0],
    ['menu folded, jobs row', () => { html.setAttribute('data-primary-nav-hidden', ''); ui.scroller.style.setProperty('--ops-strip-offset', '36px'); }, 60],
    ['menu folded', () => { html.setAttribute('data-primary-nav-hidden', ''); }, 24],
    ['button on the right', () => { split('columns', true); corner('right', 60); }, 0],
    ['button on the left', () => { split('columns', true); corner('left', 40); }, 0],
    ['wide control', () => { split('columns', true); corner('right', window.innerWidth * 0.6); }, 56],
    ['as before', () => {}, BARS],
  ];
  const seen = [];
  try {
    app.style.display = 'none';
    await frames();
    ui.head().click();
    await frames(20);
    ui.scroller.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 100 }));
    ui.scroller.scrollTop += ui.card().getBoundingClientRect().bottom - ui.scroller.getBoundingClientRect().bottom;
    await frames();
    const bottom = ui.card().getBoundingClientRect().bottom, height = ui.head().offsetHeight;
    for (const [state, set, want] of cases) {
      set();
      // The app announces a moved menu with the end of its slide.
      const fold = document.createElement('i'); fold.dataset.typingFold = ''; document.body.append(fold);
      fold.dispatchEvent(new Event('transitionend', { bubbles: true })); fold.remove();
      await frames();
      const top = headTop(), over = button.isConnected ? button.getBoundingClientRect() : null;
      const covered = !over ? [] : [...ui.head().children].filter((el) => {
        const box = el.getBoundingClientRect();
        return box.width && Math.min(box.right, over.right) - Math.max(box.left, over.left) > 0.5
          && Math.min(box.bottom, over.bottom) - Math.max(box.top, over.top) > 0.5;
      }).map((el) => el.className);
      const moved = ui.card().getBoundingClientRect().bottom - bottom;
      await (window as { __shot?: (label: string) => Promise<void> }).__shot?.(state.replace(/\W+/g, '-'));
      seen.push({ state, top, want, covered, moved, ok: Math.abs(top - want) <= 1 && !covered.length && Math.abs(moved) < 1 && ui.head().offsetHeight === height });
      reset();
    }
    // Off the top again, the header is as it was.
    split('columns', true); corner('right', 60);
    await frames();
    ui.scroller.scrollTop += ui.card().getBoundingClientRect().top - ui.scroller.getBoundingClientRect().top - 200;
    await frames();
    seen.push({ state: 'not stuck', ok: Math.abs(headTop() - 200) <= 2 && !ui.head().style.paddingRight && !ui.head().hasAttribute('data-stuck') });
    return { name: 'other panes', ok: seen.every((one) => one.ok), seen: seen.filter((one) => !one.ok) };
  } finally { reset(); app.style.display = ''; sampler.dispose(); ui.unmount(); }
}

export async function verifyOpenWholeCard(names = Object.keys(CARDS)) {
  const results: Awaited<ReturnType<typeof scenario | typeof overOtherPanes | typeof atLatest>>[] = [await overOtherPanes()];
  for (const density of ['minimal', 'preview'] as const) {
    for (const state of ['running', 'running, tall', 'finished', 'finished, tall'] as const) results.push(await atLatest(state, density));
  }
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
