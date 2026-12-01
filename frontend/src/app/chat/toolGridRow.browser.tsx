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
