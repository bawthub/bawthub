// Run on dev Vite; isolated fixture, no messages sent or backend writes:
// await (await import('/src/app/chat/ordinaryQueueStatus.browser.tsx')).runOrdinaryQueueStatusBrowserTests()
import React from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SettledOrdinaryQueuedDeliveryStatus as OrdinaryQueuedDeliveryStatus } from './OrdinaryQueuedDeliveryStatus';
import { useOrdinaryQueuedDeliveries } from './turns/ordinaryQueuedDeliveries';

const MESSAGE = 'queue-layout-browser-fixture';
const DELIVERY = 'queue-layout-browser-delivery';
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const frames = async () => {
  await new Promise(requestAnimationFrame);
  await new Promise(requestAnimationFrame);
};

function Fixture() {
  const entry = useOrdinaryQueuedDeliveries(store => store.messages[MESSAGE]);
  return <div data-fixture-transcript>
    <div style={{ height: 200 }}>Existing transcript</div>
    <div>Submitted message</div>
    {entry && <OrdinaryQueuedDeliveryStatus messageId={MESSAGE} entry={entry} />}
    <div>Message footer</div>
  </div>;
}

export async function runOrdinaryQueueStatusBrowserTests(width = 375) {
  const results: { name: string; ok: boolean; detail: unknown }[] = [];
  const record = (name: string, ok: boolean, detail: unknown) => results.push({ name, ok, detail });
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;top:0;left:0;width:${width}px;background:#111;color:white;z-index:2147483647`;
  document.body.append(host);
  const root = createRoot(host);
  const store = () => useOrdinaryQueuedDeliveries.getState();
  const height = () => host.getBoundingClientRect().height;
  const queue = (delivery = DELIVERY) => flushSync(() => store().queued(MESSAGE, 'fixture', delivery));
  const retire = (delivery = DELIVERY) => flushSync(() => store().retire(MESSAGE, delivery));
  try {
    // The status names the bot via useBots; an empty client keeps the fixture offline.
    const client = new QueryClient({ defaultOptions: { queries: { enabled: false } } });
    flushSync(() => root.render(<QueryClientProvider client={client}><Fixture /></QueryClientProvider>));
    await frames();
    const initial = height();
    queue();
    await frames();
    const queued = height();
    record('brief queue does not expand transcript', queued === initial, { initial, queued });
    retire();
    await wait(350);
    record('dispatch before display deadline leaves no late badge', height() === initial && !host.querySelector('button'), { initial, after: height() });

    queue();
    await wait(350);
    await frames();
    const button = host.querySelector('button');
    const rect = button?.getBoundingClientRect();
    record('persistent queue retains accessible cancel control', !!button && button.textContent?.includes('Cancel delivery') === true && (rect?.height ?? 0) >= 44 && host.scrollWidth <= width, { height: height(), target: rect?.height, scrollWidth: host.scrollWidth });
    const visibleHeight = height();
    flushSync(() => store().cancelling(MESSAGE, DELIVERY));
    await frames();
    record('cancellation pending retains row height and disabled control', height() === visibleHeight && host.querySelector('button')?.disabled === true, { before: visibleHeight, after: height() });
    flushSync(() => store().retryCancel(MESSAGE, DELIVERY));
    await frames();
    record('failed cancellation restores control without layout shift', height() === visibleHeight && host.querySelector('button')?.disabled === false, { before: visibleHeight, after: height() });

    queue(`${DELIVERY}-replacement`);
    await frames();
    record('new delivery does not inherit previous display deadline', height() === initial && !host.querySelector('button'), { initial, after: height() });
    retire(`${DELIVERY}-replacement`);
    await wait(350);
    record('retired replacement never reappears', height() === initial && !host.querySelector('button'), { initial, after: height() });
  } finally {
    flushSync(() => root.unmount());
    const entry = store().messages[MESSAGE];
    if (entry) store().retire(MESSAGE, entry.deliveryId);
    host.remove();
  }
  return results;
}
