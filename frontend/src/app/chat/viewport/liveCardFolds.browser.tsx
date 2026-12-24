// TASK-3873: a card that opened to full size while its call was written is folded
// (Min, Med) or takes its finished layout (Full) before the next card or text is
// painted, so what follows never moves. At Full a command's output still adds height.
// Isolated fixture: real cards, grid and scroll lock; no bot turns or writes.
// await (await import('/src/app/chat/viewport/liveCardFolds.browser.tsx')).verifyLiveCardFolds()
import React, { useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ClaudeToolCallCard from '../ClaudeToolCallCard';
import { ToolCardExpansionMemory } from '../ToolCardExpansionMemory';
import { StreamingHeightLock } from '../StreamingHeightLock';
import { GroupedToolCards } from '../GroupedToolCards';
import type { ToolCardDensity } from '../toolCardDensity';
import type { ToolActivityCall } from '../activity/agentActivity';
import { useChatScrollLock } from './useChatScrollLock';
import { NATURAL_CONTENT_STYLE } from './contentFloor';
import { createLayoutFrameSampler } from './layoutFrame.browser';

const longText = (lines: number) => Array.from({ length: lines }, (_, i) => `line ${i + 1} of a synthetic file`).join('\n');
const draft = (id: string, name: string, args: Record<string, unknown>): ToolActivityCall => ({
  key: id, toolUseId: id, callId: id, turnId: 'fold-turn', messageId: 'fold', createdAt: '2026-11-01T15:00:00Z',
  index: 1, iteration: 1, name, arguments: args, result: null, status: 'pending', argsSeq: 1, execTracked: true,
});
type LongTool = 'Write' | 'Edit' | 'Bash';
const long = (id: string, name: LongTool) => draft(id, name, name === 'Bash' ? { command: longText(60) }
  : name === 'Edit' ? { file_path: '/fixture/a.ts', old_string: longText(5), new_string: longText(60) } : { file_path: '/fixture/a.ts', content: longText(60) });
const queued = (call: ToolActivityCall): ToolActivityCall => ({ ...call, argsSeq: undefined });
const running = (call: ToolActivityCall): ToolActivityCall => ({ ...queued(call), executingAt: '2026-11-01T15:00:01Z' });
const done = (call: ToolActivityCall): ToolActivityCall => ({ ...running(call), status: 'completed', result: 'Done' });

type View = { calls: ToolActivityCall[]; text?: string };
type Api = { container: HTMLDivElement; show: (view: View) => void };
function Fixture({ expose, lock, density }: { expose: (api: Api) => void; lock: boolean; density: ToolCardDensity }) {
  const ref = useRef<HTMLDivElement>(null);
  const [view, show] = useState<View>({ calls: [] });
  const controller = useChatScrollLock({ scrollContainerRef: ref, liveTurn: true });
  useLayoutEffect(() => { expose({ container: ref.current!, show }); controller.restoreLockedAnchor(); }, [expose, controller]);
  useLayoutEffect(() => {
    if (!lock) return;
    ref.current!.scrollTop = 300;
    controller.lock();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- set the reader's place once
  }, [lock]);
  return <div ref={ref} onScroll={controller.handleScroll} onWheelCapture={controller.noteUserScrollIntent}
    style={{ height: 700, overflowY: 'auto', overflowAnchor: 'none', position: 'relative' }}>
    <div><div data-chat-natural-content style={NATURAL_CONTENT_STYLE}>
      {Array.from({ length: 15 }, (_, i) => <div key={i} data-msg-id={`h${i}`} data-scroll-anchor={`h${i}`} style={{ height: 100 }}>History {i}</div>)}
      <div data-msg-id="live" data-msg-key="live"><StreamingHeightLock active><div>
        {view.calls.length > 0 && <GroupedToolCards items={view.calls} getName={call => call.name} getKey={call => call.key} followed={!!view.text}
          renderCard={(call, followed) => <ClaudeToolCallCard call={call} defaultExpanded={density === 'expanded'} groupViewLevel={density} followed={followed} />} />}
        {view.text && <div data-next="text">{view.text}</div>}
      </div></StreamingHeightLock></div>
    </div></div>
  </div>;
}

async function scenario(width: number, scrolledUp: boolean, name: LongTool, density: ToolCardDensity) {
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;inset:0 auto auto 0;width:${width}px;z-index:2147483647;background:#0f172a;color:white;`;
  document.body.append(host);
  const write = (id: string) => long(id, name);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const root = createRoot(host);
  let api!: Api;
  const render = (lock: boolean) => root.render(<QueryClientProvider client={client}><ToolCardExpansionMemory>
    <Fixture lock={lock} density={density} expose={value => { api = value; }} /></ToolCardExpansionMemory></QueryClientProvider>);
  flushSync(() => render(false));
  const sampler = createLayoutFrameSampler();
  const card = (id: string) => host.querySelector<HTMLElement>(`[data-scroll-anchor="tool:${id}"]`);
  const height = (id: string) => card(id)?.offsetHeight ?? 0;
  const next = (id: string) => id === 'text' ? host.querySelector<HTMLElement>('[data-next]')! : card(id)!;
  /** Place in the transcript (not on screen), so following the bottom doesn't count as moving. */
  const place = (id: string) => next(id).getBoundingClientRect().top
    - host.querySelector('[data-chat-natural-content]')!.getBoundingClientRect().top;
  const settle = async (view: View, ms = 250) => {
    flushSync(() => api.show(view));
    const end = performance.now() + ms;
    do await sampler.next(); while (performance.now() < end);
  };
  /** Show what comes next and return how far it moves after its first paint. */
  const appear = async (id: string, views: View[]) => {
    let first: number | null = null; let moved = 0; let firstScreen = 0; let up = 0;
    for (const view of views) {
      flushSync(() => api.show(view));
      const end = performance.now() + 300;
      do {
        await sampler.next();
        const at = place(id); const screen = next(id).getBoundingClientRect().top;
        if (first === null) { first = at; firstScreen = screen; }
        moved = Math.max(moved, Math.abs(at - first)); up = Math.max(up, Math.abs(screen - firstScreen));
      } while (performance.now() < end);
    }
    return { moved, screen: up };
  };
  const moves: Record<string, { moved: number; screen: number }> = {};
  const checks: Record<string, boolean> = {};
  const folds = density !== 'expanded';
  try {
    for (let i = 0; i < 8; i++) await sampler.next();
    if (scrolledUp) { flushSync(() => render(true)); for (let i = 0; i < 8; i++) await sampler.next(); }
    else api.container.scrollTop = api.container.scrollHeight;
    const readerTop = () => host.querySelector<HTMLElement>('[data-msg-id="h4"]')!.getBoundingClientRect().top;
    const reader = readerTop();

    // One long write, then a new card.
    const a = write('a');
    await settle({ calls: [a] });
    const open = height('a');
    checks.opensFullSize = open > 250;
    await settle({ calls: [queued(a)] });
    await settle({ calls: [running(a)] }, 1300);
    checks.staysOpenWhileRunning = folds ? height('a') === open : height('a') > 250;
    const b = draft('b', 'Read', { file_path: '/fixture/b.ts' });
    await settle({ calls: [done(a)] });
    checks.foldsWhenDone = !folds || height('a') < open - 80;
    moves.afterDone = await appear('b', [{ calls: [done(a), b] }]);

    // Several calls in one message: the next is written before the first has run.
    const c = write('c'); const before = [done(a), done(b)];
    await settle({ calls: [...before, c] });
    const d = draft('d', 'Bash', { command: 'ls' });
    moves.sameMessage = await appear('d', [{ calls: [...before, c, d] }, { calls: [...before, queued(c), d] },
      { calls: [...before, running(c), queued(d)] }, { calls: [...before, done(c), queued(d)] }]);
    checks.foldsForSibling = !folds || height('c') < open - 80;

    // Text follows a card still open.
    const e = write('e'); const settled = [...before, done(c), done(d)];
    await settle({ calls: [...settled, e] });
    moves.text = await appear('text', [{ calls: [...settled, e], text: 'Next words' }, { calls: [...settled, queued(e)], text: 'Next words' }]);

    // One-line commands never open.
    const f = draft('f', 'Bash', { command: 'git status' });
    await settle({ calls: [...settled, done(e), f] });
    const quick = card('f')!.dataset.toolExpanded === 'false';
    await settle({ calls: [...settled, done(e), done(f)] });
    checks.shortStaysSmall = !folds || quick && card('f')!.dataset.toolExpanded === 'false';

    // Min: a command already running for a while stays open, at one height.
    if (density === 'minimal') {
      const g = running(draft('g', 'Bash', { command: 'sleep 5' })); const h = draft('h', 'Read', { file_path: '/fixture/h.ts' });
      const all = [...settled, done(e), done(f)];
      await settle({ calls: [...all, g] }, 1300);
      checks.longRunStaysOpen = height('g') > 50;
      moves.longRun = await appear('h', [{ calls: [...all, g, h] }, { calls: [...all, { ...done(g), result: longText(20) }, h] }]);
    }
    // Three short calls in one message, their results late and one by one.
    // Commands always stack; at 1440 searches pair, with the third below the pair.
    if (folds) for (const tool of ['Bash', 'Grep']) {
      const [p, q, r] = ['p', 'q', 'r'].map(id => draft(tool + id, tool, tool === 'Bash' ? { command: `echo ${id}` } : { pattern: id }));
      const all = [...settled, done(e), done(f)];
      const out = (call: ToolActivityCall) => ({ ...done(call), result: longText(20) });
      await settle({ calls: [...all, p] });
      moves[`${tool} second`] = await appear(q.key, [{ calls: [...all, p, q] }, { calls: [...all, queued(p), q] }]);
      moves[`${tool} third`] = await appear(r.key, [{ calls: [...all, queued(p), queued(q), r] },
        { calls: [...all, running(p), running(q), running(r)] }, { calls: [...all, out(p), running(q), running(r)] },
        { calls: [...all, out(p), out(q), running(r)] }, { calls: [...all, out(p), out(q), out(r)] }]);
      if (tool === 'Grep' && width >= 1200) checks.thirdBelowPair = place(p.key) === place(q.key) && place(r.key) > place(q.key);
    }
    checks.nextNeverMoves = Object.values(moves).every(move => move.moved <= 1);
    checks.readerHeld = !scrolledUp || Math.abs(readerTop() - reader) <= 1;
    return { width, scrolledUp, name, density, ok: Object.values(checks).every(Boolean), checks, moves, open };
  } finally { sampler.dispose(); flushSync(() => root.unmount()); client.clear(); host.remove(); }
}

export async function verifyLiveCardFolds() {
  const width = window.innerWidth;
  const results: Awaited<ReturnType<typeof scenario>>[] = [];
  for (const density of ['minimal', 'preview', 'expanded'] as const) {
    const tools: LongTool[] = density === 'expanded' ? ['Write', 'Edit'] : ['Write', 'Edit', 'Bash'];
    for (const name of tools) results.push(await scenario(width, false, name, density));
    results.push(await scenario(width, true, 'Write', density));
  }
  return { ok: results.every(result => result.ok), results };
}
