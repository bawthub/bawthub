// Mounted real-card regression; no bot turns or persistent preference writes.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ClaudeToolCallCard from '../ClaudeToolCallCard';
import { GroupedToolCards } from '../GroupedToolCards';
import type { ToolActivityCall } from '../activity/agentActivity';
import { PENDING_TOOL_PREVIEW_DELAY_MS as DELAY } from '../useDelayedToolPreview';

const frames = async (count = 2) => {
  for (let i = 0; i < count; i++) await new Promise(requestAnimationFrame);
};
const calls: ToolActivityCall[] = ['Write', 'Bash', 'Read', 'codex_custom'].map((name, index) => ({
  key: `delay-${index}`, toolUseId: `delay-${index}`, turnId: 'delay-fixture', messageId: 'delay-fixture',
  createdAt: '', index, iteration: 0, name, status: 'pending',
  arguments: { file_path: '/fixture.ts', content: 'const fixture = true;\n'.repeat(50), command: 'printf fixture\n'.repeat(30) },
  result: 'fixture output\n'.repeat(40),
}));

export async function verifyToolExpansionDelay(width = 900) {
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;inset:0 auto auto 0;width:${width}px;background:#111;color:white;z-index:2147483647;`;
  document.body.append(host);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  const root = createRoot(host);
  const results: { name: string; ok: boolean; detail?: unknown }[] = [];
  const record = (name: string, ok: boolean, detail?: unknown) => results.push({ name, ok, detail });
  const cards = () => [...host.querySelectorAll<HTMLElement>('[data-tool-expanded]')];
  const read = () => cards().map(card => ({ expanded: card.dataset.toolExpanded === 'true',
    ownsRow: card.dataset.toolOwnsRow === 'true', hidden: !card.querySelector('.tool-card-body'),
    width: card.getBoundingClientRect().width, height: card.getBoundingClientRect().height }));
  const render = (density: 'minimal' | 'preview' | 'expanded', pending: boolean) => flushSync(() => root.render(
    <QueryClientProvider client={client}><GroupedToolCards items={calls} getName={call => call.name}
      getKey={call => call.key} renderCard={call => {
        const current = { ...call, status: pending ? 'pending' as const : 'completed' as const };
        return <ClaudeToolCallCard call={current} defaultExpanded={false} groupViewLevel={density} />;
      }} /></QueryClientProvider>));
  try {
    for (const density of ['minimal', 'preview'] as const) {
      // Switch through Full to clear local overrides and reset the old timer.
      render('expanded', false);
      render(density, true);
      const nodes = cards();
      record(`${density}: four representative real cards mounted`, nodes.length === 4);
      const quiet = read();
      record(`${density}: pending starts at selected density`, quiet.every(card => !card.expanded && card.hidden === (density === 'minimal') && !card.ownsRow), quiet);
      render(density, false);
      await new Promise(resolve => setTimeout(resolve, DELAY + 50));
      record(`${density}: fast completion cancels reveal`, read().every(card => !card.expanded && card.hidden === (density === 'minimal')));
      render(density, true);
      const start = performance.now();
      const samples: ReturnType<typeof read>[] = [];
      while (performance.now() - start < DELAY - 100) {
        samples.push(read());
        await frames(1);
      }
      record(`${density}: no early body/row promotion in sampled frames`, samples.every(sample => sample.every(card => !card.expanded && card.hidden === (density === 'minimal') && !card.ownsRow)));
      await new Promise(resolve => setTimeout(resolve, 200));
      await frames();
      record(`${density}: delayed running promotion reaches expected level`, read().every(card => card.expanded === (density === 'preview') && !card.hidden && card.ownsRow), read());
      render(density, false);
      record(`${density}: successful completion returns immediately to selected density`, read().every(card => !card.expanded && card.hidden === (density === 'minimal') && !card.ownsRow));
      record(`${density}: completion preserves actual card nodes`, cards().every((card, i) => card === nodes[i]));
      record(`${density}: no horizontal overflow`, host.scrollWidth <= host.clientWidth + 1);
    }
    render('expanded', true);
    record('Full remains immediately expanded', read().every(card => card.expanded && !card.hidden));
    render('expanded', false);
    record('Full remains expanded on completion', read().every(card => card.expanded && !card.hidden));
  } finally {
    flushSync(() => root.unmount());
    client.clear();
    host.remove();
  }
  return { width, passed: results.filter(result => result.ok).length, total: results.length, results,
    checks: Object.fromEntries(results.map(result => [result.name, result.ok])) };
}
