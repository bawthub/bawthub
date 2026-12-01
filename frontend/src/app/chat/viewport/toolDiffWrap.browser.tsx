// Isolated real-card replay; never changes saved preferences or runs a bot.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ClaudeToolCallCard from '../ClaudeToolCallCard';
import type { ToolActivityCall } from '../activity/agentActivity';

export async function verifyToolDiffWrap(width = 375) {
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;top:0;left:0;width:${width}px;background:#071426;z-index:2147483647;`;
  document.body.append(host);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  const root = createRoot(host);
  const call: ToolActivityCall = {
    key: 'diff-wrap-fixture', turnId: 'fixture', messageId: 'fixture', name: 'Edit',
    index: 1, iteration: 1, createdAt: new Date().toISOString(), status: 'completed', result: 'done',
    arguments: { file_path: 'fixture.ts', old_string: 'old ' + 'long line '.repeat(40), new_string: 'new ' + 'long line '.repeat(40) },
  };
  const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame); };
  const line = (scope: ParentNode) => scope.querySelector<HTMLElement>('span.whitespace-pre, span.whitespace-pre-wrap');
  const checks: { name: string; ok: boolean }[] = [];
  try {
    flushSync(() => root.render(<QueryClientProvider client={client}><React.Suspense fallback="Loading">
      <ClaudeToolCallCard call={call} defaultExpanded />
    </React.Suspense></QueryClientProvider>));
    for (let i = 0; i < 30 && !line(host); i++) { await new Promise(resolve => setTimeout(resolve, 50)); }
    const toggle = () => host.querySelector<HTMLButtonElement>('button[title="Wrap lines"], button[title="Scroll horizontally"]')!;
    for (const wrap of [false, true]) {
      if ((toggle().title === 'Scroll horizontally') !== wrap) { toggle().click(); await settle(); }
      checks.push({ name: `inline wrap=${wrap}`, ok: !!line(host) && getComputedStyle(line(host)!).whiteSpace === (wrap ? 'pre-wrap' : 'pre') });
      const scroller = host.querySelector<HTMLElement>('.overflow-x-auto');
      checks.push({ name: `inline overflow wrap=${wrap}`, ok: wrap ? host.scrollWidth <= host.clientWidth : !!scroller && scroller.scrollWidth > scroller.clientWidth });
      host.querySelector<HTMLButtonElement>('button[title="Fullscreen"]')!.click();
      await settle();
      const modal = document.querySelector('.tool-fullscreen')!;
      checks.push({ name: `fullscreen inherits wrap=${wrap}`, ok: !!line(modal) && getComputedStyle(line(modal)!).whiteSpace === (wrap ? 'pre-wrap' : 'pre') });
      document.querySelector<HTMLButtonElement>('button[aria-label="Close fullscreen"]')!.click();
      await settle();
    }
    return { width, checks };
  } finally {
    flushSync(() => root.unmount()); client.clear(); host.remove();
  }
}
