// Dev-only read-only DOM fixture for Bash Med/Full layouts at wide and pane widths.
// await (await import('/src/app/chat/toolBodies/bashPreview.browser.tsx')).runBashPreviewBrowserTests(375)
import React from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ClaudeToolCallCard from '../ClaudeToolCallCard';
import { ToolCardExpansionMemory } from '../ToolCardExpansionMemory';
import type { ToolActivityCall } from '../activity/agentActivity';

const command = "printf 'first line'\nprintf 'second line'\nprintf 'third line'";
const base: ToolActivityCall = {
  key: 'bash-med-fixture', toolUseId: 'bash-med-fixture', turnId: 'fixture', messageId: 'fixture',
  createdAt: '2026-10-31T00:00:00Z', index: 1, iteration: 1,
  name: 'Bash', arguments: { command }, result: 'first line\nsecond line\nthird line', status: 'completed',
};

export async function runBashPreviewBrowserTests(width = 900) {
  const results: { name: string; ok: boolean; detail: unknown }[] = [];
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;top:0;left:0;width:${width}px;z-index:2147483647;background:#111;color:white;padding:12px;box-sizing:border-box;`;
  document.body.append(host);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
  let root = createRoot(host);
  const frame = () => new Promise(requestAnimationFrame);
  const render = async (call: ToolActivityCall) => {
    flushSync(() => root.unmount());
    root = createRoot(host);
    flushSync(() => root.render(<QueryClientProvider client={client}><ToolCardExpansionMemory>
      <ClaudeToolCallCard call={call} defaultExpanded={false} groupViewLevel="preview" />
    </ToolCardExpansionMemory></QueryClientProvider>));
    await frame();
    await frame();
  };
  const sample = () => {
    const body = host.querySelector<HTMLElement>('.tool-card-body')!;
    const panes = body.querySelectorAll<HTMLElement>('.group\\/block');
    const cmd = panes[0].querySelector('pre')!;
    const output = panes[1]?.querySelector('pre');
    return { body, panes, cmd, output, card: host.querySelector<HTMLElement>('.tool-card')! };
  };
  const record = (name: string, ok: boolean, detail: unknown) => results.push({ name, ok, detail });
  try {
    await render(base);
    const { body, cmd, output, card } = sample();
    const commandHeight = cmd.getBoundingClientRect().height;
    const outputVisible = !!output && output.getBoundingClientRect().top < body.getBoundingClientRect().bottom;
    record('completed Med shows >1 command line inside outer 160px clamp', commandHeight > 30 && body.getBoundingClientRect().height <= 161 && outputVisible,
      { commandHeight, bodyHeight: body.getBoundingClientRect().height, outputVisible });
    record('Bash body stays within pane with no horizontal overflow', host.scrollWidth <= host.clientWidth,
      { scrollWidth: host.scrollWidth, clientWidth: host.clientWidth });
    const responseLabel = body.querySelector<HTMLElement>('[data-tool-response-label="1"]');
    record('Bash has one compact Request and Response visible in Med', body.querySelectorAll('[data-tool-request="1"]').length === 1
      && body.querySelectorAll('[data-tool-response-label="1"]').length === 1 && !!responseLabel
      && responseLabel.getBoundingClientRect().bottom <= body.getBoundingClientRect().bottom,
      { responseLabelBottom: responseLabel?.getBoundingClientRect().bottom, bodyBottom: body.getBoundingClientRect().bottom });
    card.querySelector<HTMLElement>('[role="button"]')!.click();
    await frame();
    record('manual Full reveals complete command and output', cmd.getBoundingClientRect().height > 30 && !!output && output.getBoundingClientRect().height > 0
      && card.dataset.toolExpanded === 'true', { expanded: card.dataset.toolExpanded });
    if (width <= 480) {
      // A long *single* command soft-wraps past Med's shared 160px budget.
      // Response may intentionally sit below that preview; the existing body
      // disclosure must expose it rather than silently losing the output.
      const wrappedCommand = `printf '%s\\n' ${Array.from({ length: 32 }, (_, i) => `'wrapped argument ${i}'`).join(' ')}`;
      const marker = 'WRAPPED_COMMAND_OUTPUT_END';
      await render({ ...base, arguments: { command: wrappedCommand }, result: marker });
      const wrapped = sample();
      const clippedBottom = wrapped.body.getBoundingClientRect().bottom;
      const disclosure = wrapped.body.matches('[aria-label="Expand tool call"][role="button"][tabindex="0"]');
      record('narrow Med soft-wraps one command beyond the shared preview budget',
        !wrappedCommand.includes('\n') && wrapped.cmd.getBoundingClientRect().height > 160
          && wrapped.body.getBoundingClientRect().height <= 161,
        { commandHeight: wrapped.cmd.getBoundingClientRect().height, bodyHeight: wrapped.body.getBoundingClientRect().height });
      record('narrow Med clipped output remains discoverable through its expansion control',
        disclosure && !!wrapped.output && wrapped.output.textContent?.includes(marker) === true
          && wrapped.output.getBoundingClientRect().top >= clippedBottom,
        { disclosure, outputTop: wrapped.output?.getBoundingClientRect().top, clippedBottom });
      wrapped.body.click();
      await frame();
      await frame();
      const full = sample();
      record('expanding narrow Med reveals previously clipped output and complete command',
        full.card.dataset.toolExpanded === 'true' && getComputedStyle(full.body).maxHeight === 'none'
          && !!full.output && full.output.textContent?.includes(marker) === true
          && full.output.getBoundingClientRect().bottom <= full.body.getBoundingClientRect().bottom
          && full.cmd.getBoundingClientRect().bottom <= full.body.getBoundingClientRect().bottom
          && full.body.getBoundingClientRect().height > 160,
        { bodyHeight: full.body.getBoundingClientRect().height, outputBottom: full.output?.getBoundingClientRect().bottom,
          bodyBottom: full.body.getBoundingClientRect().bottom });
      record('expanded wrapped Bash stays within the narrow pane', host.scrollWidth <= host.clientWidth,
        { scrollWidth: host.scrollWidth, clientWidth: host.clientWidth });
    }
    await render({ ...base, status: 'pending', result: null });
    const pending = host.querySelector<HTMLElement>('.tool-card-body')!;
    const pendingCommand = pending.querySelector('pre')!;
    record('pending Med Bash shows full multiline command', pendingCommand.getBoundingClientRect().height > 30 && pending.scrollHeight >= pending.clientHeight,
      { commandHeight: pendingCommand.getBoundingClientRect().height, bodyHeight: pending.getBoundingClientRect().height });
  } finally {
    flushSync(() => root.unmount());
    client.clear();
    host.remove();
  }
  return { width, passed: results.filter(result => result.ok).length, total: results.length, results };
}
