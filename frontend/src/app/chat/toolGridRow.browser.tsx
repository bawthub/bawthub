// TASK-1465. Dev-only, isolated DOM fixture: real cards and grid, no tool runs,
// preferences or backend writes.
// await (await import('/src/app/chat/toolGridRow.browser.tsx')).runToolGridRowBrowserTests()
import React from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ClaudeToolCallCard from './ClaudeToolCallCard';
import AgentActivityRow from './AgentActivityRow';
import { GroupedToolCards } from './GroupedToolCards';
import { TOOL_CARD_GROUP_MIN_WIDTH } from './toolLayout';
import type { ToolActivityCall } from './activity/agentActivity';

const frames = async (count = 4) => {
  for (let i = 0; i < count; i++) await new Promise(requestAnimationFrame);
};
const call = (key: string, name: string, extra: Partial<ToolActivityCall> = {}): ToolActivityCall => ({
  key, toolUseId: key, turnId: 'grid-fixture', messageId: 'grid-fixture', createdAt: '2026-10-25T00:00:00Z',
  index: 1, iteration: 1, name, arguments: { target: '[data-fixture]' }, status: 'completed',
  result: 'ok', ...extra,
});
const failed = { status: 'completed' as const, error: true, result: '### Error\nError: strict mode violation' };

export async function runToolGridRowBrowserTests(width = TOOL_CARD_GROUP_MIN_WIDTH + 200) {
  const results: { name: string; ok: boolean; detail: unknown }[] = [];
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;top:0;left:0;width:${width}px;z-index:2147483647;background:#111;color:white;`;
  document.body.append(host);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  const root = createRoot(host);
  const record = (name: string, ok: boolean, detail: unknown = null) => results.push({ name, ok, detail });
  try {
    for (const generic of [false, true]) {
      const name = generic ? 'legacy_custom' : 'mcp__playwright__browser_snapshot';
      const calls = [
        call('ok-1', name), call('failed', name, failed), call('ok-2', name), call('clicked', name),
        call('ok-3', name), call('ok-4', name),
      ];
      // Generic cards render through the legacy row, which groups them and
      // opens a historical group at Min.
      flushSync(() => root.render(<QueryClientProvider client={client}>{generic
        ? <AgentActivityRow messageId="grid-fixture" calls={calls} pending={false} defaultCollapsed={false} />
        : <GroupedToolCards items={calls} getName={item => item.name} getKey={item => item.key}
          renderCard={item => <ClaudeToolCallCard call={item} defaultExpanded={false} groupViewLevel="minimal" />} />
      }</QueryClientProvider>));
      await frames(6);
      const cards = [...host.querySelectorAll<HTMLElement>('.tool-card')];
      const grid = cards[0].parentElement!;
      const full = grid.getBoundingClientRect().width;
      const widths = cards.map(card => card.getBoundingClientRect().width);
      const prefix = generic ? 'generic' : 'specialized';
      record(`${prefix}: the group is two columns`, getComputedStyle(grid).gridTemplateColumns.split(' ').length === 2,
        getComputedStyle(grid).gridTemplateColumns);
      cards[3].querySelector<HTMLElement>('[aria-expanded]')!.click();
      await frames(6);
      const clicked = cards[3].getBoundingClientRect().width;
      const failedCard = cards[1];
      record(`${prefix}: a clicked card takes the full row`, Math.abs(clicked - full) <= 1, { clicked, full });
      record(`${prefix}: a failed card opens on its own`, failedCard.dataset.toolExpanded === 'false'
        && !!failedCard.querySelector('.tool-card-body'), failedCard.dataset);
      record(`${prefix}: the failed card takes the full row like the clicked one`,
        Math.abs(failedCard.getBoundingClientRect().width - clicked) <= 1,
        { failed: failedCard.getBoundingClientRect().width, clicked });
      record(`${prefix}: header-only cards still pair`, widths[4] < full / 2 + 1 && Math.abs(widths[4] - widths[5]) <= 1
        && cards[4].getBoundingClientRect().top === cards[5].getBoundingClientRect().top, widths);
    }
  } finally {
    flushSync(() => root.unmount());
    client.clear();
    host.remove();
  }
  return results;
}

const PICTURES = 'mcp__bawthub__attachment_get';
/** Plain drawings of a wide and a phone-shaped capture, since the fixture backend has no uploads. */
const drawing = (width: number, height: number) => {
  const canvas = Object.assign(document.createElement('canvas'), { width, height });
  const paint = canvas.getContext('2d')!;
  paint.fillStyle = '#1e3a5f'; paint.fillRect(0, 0, width, height);
  paint.fillStyle = '#7dd3fc';
  for (let y = 16; y < height - 16; y += 28) paint.fillRect(16, y, (width - 32) * (y % 3 ? 0.9 : 0.5), 10);
  return canvas.toDataURL();
};
const SIZES = [[400, 250], [200, 400], [200, 400], [400, 250]];
const picture = (id: number, name = PICTURES): ToolActivityCall => name === PICTURES
  ? call(`pic-${id}`, name, { arguments: { ref: `ma_sample${id}` },
    result: JSON.stringify({ ref: `ma_sample${id}`, images: 1, items: [{ ref: `ma_sample${id}`, bytes: 15524 }] }) })
  : call(`pic-${id}`, name, { arguments: { [name === 'Read' ? 'file_path' : 'path']: `/work/captures/sample${id}.png` }, result: '[image]',
    attachments: [{ assetId: `ma_sample${id}`, kind: 'image', mimeType: 'image/png', width: SIZES[id - 1][0], height: SIZES[id - 1][1], urls: { original: `/sample${id}.png` } }] });
const waiting = (done: ToolActivityCall): ToolActivityCall => ({ ...done, status: 'pending', result: null, attachments: undefined, createdAt: new Date().toISOString() });
/** Still being written: no arguments yet, or a file name cut short. */
const writing = (done: ToolActivityCall, args: Record<string, unknown> = {}): ToolActivityCall => ({ ...waiting(done), arguments: args, argsSeq: 1 });

/** TASK-4809: picture cards share a row sooner than text cards, and a call that
 *  arrives or finishes, in any order, moves none of the cards already placed. */
export async function runPictureCardsBrowserTests() {
  const results: { name: string; ok: boolean; detail: unknown }[] = [];
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  const drawings = SIZES.map(([width, height]) => drawing(width, height));
  for (const tool of [PICTURES, 'Read', 'image_view']) {
  const [p1, p2, p3, p4] = [1, 2, 3, 4].map(id => picture(id, tool));
  const arrivals: [string, ToolActivityCall[]][] = [
    ['first running', [waiting(p1)]],
    ['second running', [waiting(p1), waiting(p2)]],
    ['second done first', [waiting(p1), p2]],
    ['first done', [p1, p2]],
    ['two more running', [p1, p2, waiting(p3), waiting(p4)]],
    ['fourth done', [p1, p2, waiting(p3), p4]],
    ['all done', [p1, p2, p3, p4]],
  ];
  for (const density of ['preview', 'minimal'] as const) {
    for (const width of [344, 689, 690, 900, 1000, 1389, 1390, 1400]) {
      const host = document.createElement('div');
      host.style.cssText = `position:fixed;top:0;left:0;width:${width}px;z-index:2147483647;background:#0f172a;color:white;`;
      document.body.append(host);
      const root = createRoot(host);
      const record = (name: string, ok: boolean, detail: unknown = null) => results.push({ name: `${tool} ${width}px ${density}: ${name}`, ok, detail });
      const show = async (calls: ToolActivityCall[]) => {
        flushSync(() => root.render(<QueryClientProvider client={client}>
          <GroupedToolCards items={calls} getName={item => item.name} getKey={item => item.key}
            renderCard={(item, followed) => <ClaudeToolCallCard call={item} defaultExpanded={false} groupViewLevel={density} followed={followed} />} />
        </QueryClientProvider>));
        host.querySelectorAll<HTMLImageElement>('img').forEach(img => {
          const id = Number(/sample(\d)/.exec(img.src)?.[1]);
          if (id) img.src = drawings[id - 1];
        });
        await frames(4);
        return [...host.querySelectorAll<HTMLElement>('.tool-card')].map(card => {
          const { left, top, width: cardWidth } = card.getBoundingClientRect();
          return { left, top, width: cardWidth };
        });
      };
      const near = (a: number, b: number) => Math.abs(a - b) <= 1;
      const columns = width >= 1390 ? 4 : width >= 690 ? 2 : 1;
      const share = (count: number) => (width - (count - 1) * 10) / count;
      try {
        let before: Awaited<ReturnType<typeof show>> = [];
        for (const [name, calls] of arrivals) {
          let now = await show(calls);
          if (name === 'first running' && density === 'minimal') {
            // Measure with Min's preview of the running call open.
            const previewed = () => !!host.querySelector('.tool-auto-preview');
            for (const start = performance.now(); !previewed() && performance.now() - start < 5000;) await frames(1);
            record('the running call shows its preview', previewed());
            now = await show(calls);
          }
          record(`${name}: every card has its column`, now.length === calls.length && now.every((card, i) =>
            near(card.width, share(columns)) && near(card.left, (i % columns) * (share(columns) + 10))), now);
          // Cards in or above the first row that changed keep their place.
          const changed = calls.findIndex((item, i) => i >= before.length || item !== arrivals[arrivals.findIndex(([n]) => n === name) - 1]?.[1][i]);
          const settled = before.filter((_, i) => Math.floor(i / columns) <= Math.floor(changed / columns));
          record(`${name}: nothing above moved`, settled.every((card, i) => near(card.top, now[i].top)), { before, now });
          before = now;
        }
        if (density === 'preview') {
          await (window as { __shot?: (label: string) => Promise<void> }).__shot?.(`${tool}-four-${width}`);
          host.querySelectorAll<HTMLElement>('.tool-card-head')[1].click();
          const opened = await show([p1, p2, p3, p4]);
          record('an opened card takes the full row', near(opened[1].width, width) && near(opened[0].width, share(columns)), opened);
          await (window as { __shot?: (label: string) => Promise<void> }).__shot?.(`${tool}-opened-${width}`);
          host.querySelectorAll<HTMLElement>('.tool-card-head')[1].click();
          await frames(4);
        }

        // Anything but pictures takes what a text card takes.
        const textWidth = width >= 1000 ? share(2) : width;
        const mixed = tool !== PICTURES ? call('mixed', tool, { arguments: { file_path: '/work/notes.md' }, result: 'plain words' }) : call('mixed', PICTURES, { arguments: { ref: 'TASK-1' }, result: JSON.stringify({ ref: 'TASK-1', images: 2,
          items: [{ ref: 'ma_sample1', bytes: 1 }, { ref: 'ma_gone', error: 'not found' }] }) });
        const withMixed = await show([p1, mixed, p2]);
        record('a mixed card is as wide as a text card', near(withMixed[0].width, share(columns)) && near(withMixed[1].width, textWidth)
          && near(withMixed[2].width, share(columns)), withMixed);
        const withFailed = await show([p1, call('broken', tool, { ...failed, arguments: p1.arguments }), p2]);
        record('a failed card takes the full row', near(withFailed[0].width, share(columns)) && near(withFailed[1].width, width), withFailed);
        if (tool !== PICTURES) {
          // Beside a picture a call takes its place before its file name is whole; alone it starts as any Read.
          const cut = writing(p2, { file_path: '/work/captures/sam' });
          const wrote: boolean[] = [];
          for (const next of [writing(p2), cut, waiting(p2), p2]) {
            const [first, second] = await show([p1, next]);
            wrote.push(near(first.top, 0) && near(second.width, share(columns)) && near(second.left, columns > 1 ? share(columns) + 10 : 0));
          }
          record('written beside a picture, it never moves', wrote.every(Boolean), wrote);
          await show([p1, cut]);
          for (const start = performance.now(); performance.now() - start < 1200;) await frames(1);
          const slow = await show([p1, cut]);
          record('nor when it is written slowly', near(slow[1].width, share(columns)), slow);
          const notes = { ...mixed, key: 'notes' };
          const texts: boolean[] = [];
          for (const next of [writing(notes), writing(notes, { file_path: '/work/no' }), waiting(notes), notes]) {
            texts.push(near((await show([next]))[0].width, width));
            texts.push((await show([mixed, next])).every(card => near(card.width, textWidth)));
          }
          record('a text Read keeps its width throughout', texts.every(Boolean), texts);
        }
        const text = [1, 2].map(id => call(`text-${id}`, 'mcp__bawthub__messages_context'));
        const oneText = await show([text[0]]);
        const twoText = await show(text);
        record('text cards are unchanged', near(oneText[0].width, width) && twoText.every(card => near(card.width, textWidth)), { oneText, twoText });
      } finally {
        flushSync(() => root.unmount());
        host.remove();
      }
    }
  }
  }
  client.clear();
  return results;
}
