// Isolated dev fixture: actual cards, no tool executions or backend writes.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ClaudeToolCallCard from '../ClaudeToolCallCard';
import type { ToolActivityCall } from '../activity/agentActivity';

export async function verifyActiveToolLayout(width = 375, keep = false) {
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;inset:0 auto auto 0;width:${width}px;padding:16px;background:#071426;color:white;z-index:2147483647;`;
  document.body.append(host);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  const root = createRoot(host);
  const base: ToolActivityCall = {
    key: 'active-layout', turnId: 'fixture', messageId: 'fixture', index: 1, iteration: 1,
    createdAt: new Date(Date.now() - 15000).toISOString(), name: 'Bash', status: 'pending', result: null,
    arguments: {
      description: 'Create and independently verify the archive before preparing the exact deletion list for approval',
      command: 'ssh -o BatchMode=yes -o ConnectTimeout=10 backup-host "archive-tool verify --archive /backups/application/database-before-cleanup.tar.gz --check-all-files --report"',
    },
  };
  const calls = [base, { ...base, key: 'queued-layout', execTracked: true, arguments: {
    description: 'Check legacy-table metadata and report row counts without changing any data',
    command: 'pgq application -X -v ON_ERROR_STOP=1 -c "SELECT table_name, row_count FROM legacy_table_audit ORDER BY table_name;"',
  } }, { ...base, key: 'inspect-layout', name: 'mcp__example__inspect', arguments: { path: `/workspace/${'long-directory/'.repeat(8)}settings.ts`, offset: 120, limit: 80 } }];
  flushSync(() => root.render(<QueryClientProvider client={client}><div className="space-y-3">
    {calls.map(call => <ClaudeToolCallCard key={call.key} call={call} defaultExpanded={false} groupViewLevel="minimal" />)}
  </div></QueryClientProvider>));
  await new Promise(resolve => setTimeout(resolve, 1300));
  await new Promise(requestAnimationFrame);
  const cards = [...host.querySelectorAll<HTMLElement>('[data-tool-expanded]')];
  const checks = cards.map(card => {
    const body = card.querySelector<HTMLElement>('[data-active-tool-preview]')!;
    const pre = body.querySelector('pre')!;
    const description = card.querySelector<HTMLElement>('[aria-expanded] span.truncate[title]');
    const style = getComputedStyle(pre);
    return {
      inputWraps: style.whiteSpace === 'pre-wrap' && style.overflowWrap === 'anywhere',
      inputLines: style.webkitLineClamp,
      inputHeightBounded: pre.clientHeight <= Number.parseFloat(style.lineHeight) * 4 + 1,
      shellPromptInline: !pre.querySelector('code') || getComputedStyle(pre.querySelector('code')!).display === 'inline',
      noHorizontalOverflow: card.scrollWidth <= card.clientWidth,
      descriptionInHeaderOnly: !!description && !body.textContent?.includes(description.textContent!),
      descriptionHasSpace: !!description && description.clientWidth > 20,
      bodyUnclipped: body.getBoundingClientRect().bottom <= card.getBoundingClientRect().bottom,
      headerHeight: card.querySelector('[aria-expanded]')!.getBoundingClientRect().height,
      height: card.getBoundingClientRect().height,
    };
  });
  if (!keep) { flushSync(() => root.unmount()); client.clear(); host.remove(); }
  return { width, checks };
}
