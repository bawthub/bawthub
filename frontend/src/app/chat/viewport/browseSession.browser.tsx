// TASK-4802: one browser is one card. When the browsing ends the card shrinks to a
// thumbnail, and nothing the reader has on screen may move for it.
// Run: node scripts/browser-checks/run.mjs browse-session
import React, { useLayoutEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import MessageList from '../MessageList';
import { ChatStreamProvider, useChatStream } from '../stream/ChatStreamContext';
import { useChatStore, type Message, type MessageAttachment } from '../useChatStore';
import { canonicalMessageAuthor } from '../messageAuthor';
import type { ToolActivityCall } from '../activity/agentActivity';
import { useChatScrollLock } from './useChatScrollLock';
import { useBackgroundJobsPane, BackgroundJobsPaneContext, landingScrollTop } from './backgroundJobsPane';
import { PreferencesProvider } from '@/lib/preferences';
import { VoiceCallProvider } from '@/app/VoiceCallContext';

const noop = () => {};
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
const author = canonicalMessageAuthor('bot', 'browse-fixture');
const at = (minute: number) => new Date(Date.UTC(2026, 10, 1, 12, minute)).toISOString();
const PICTURE = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="800"><rect width="1280" height="800" fill="#e2e8f0"/><text x="80" y="140" font-size="64">Example shop</text></svg>')}`;
const LONG = Array.from({ length: 40 }, (_, i) => `Paragraph ${i} of the answer, long enough to be a line or two on a phone.`).join('\n\n');
const EARLIER = 24;

/** The chat with the browsing reply `stage`: being written, finished, or followed by another that browses on. */
function chat(bot: string, stage: 'live' | 'done' | 'later') {
  const picture = (n: number): MessageAttachment => ({ kind: 'image', assetId: `${bot}-p${n}`, mimeType: 'image/svg+xml', width: 1280, height: 800, urls: { original: PICTURE, preview: PICTURE, thumb: PICTURE } } as MessageAttachment);
  const step = (n: number, args: object, facts: object, asked: string): ToolActivityCall => ({
    key: `${bot}-c${n}`, toolUseId: `${bot}-c${n}`, turnId: `${asked}-turn`, messageId: asked, createdAt: at(100 + n / 10), index: n, iteration: 1, textOffset: 0,
    name: 'mcp__bawthub__web_browse', arguments: args, status: 'completed', attachments: [picture(n)],
    result: [{ type: 'text', text: JSON.stringify({ untrusted_content: true, data: JSON.stringify(facts) }) }],
  } as ToolActivityCall);
  const messages: Message[] = Array.from({ length: EARLIER }, (_, i) => ({
    id: `${bot}-${i}`, animate: false, content: `Message ${i}.`, timestamp: at(i),
    ...(i % 2 ? { role: 'assistant' as const, author, replyToMessageId: `${bot}-${i - 1}` } : { role: 'user' as const }),
  }));
  const asked = `${bot}-ask`;
  const again = `${bot}-again`;
  messages.push({ id: asked, role: 'user', animate: false, content: 'Compare the plans.', timestamp: at(99) });
  const activity: Record<string, ToolActivityCall[]> = { [asked]: [
    step(1, { action: 'open', url: 'https://shop.example' }, { title: 'Example shop' }, asked),
    step(2, { action: 'click', target: 'Plans' }, { title: 'Plans' }, asked),
    step(3, { action: 'read' }, { title: 'Plans' }, asked),
  ] };
  if (stage !== 'live') messages.push({ id: `${bot}-answer`, role: 'assistant', author, animate: false, content: LONG, replyToMessageId: asked, timestamp: at(101) });
  if (stage === 'later') {
    messages.push({ id: again, role: 'user', animate: false, content: 'And the returns page?', timestamp: at(102) },
      { id: `${bot}-answer2`, role: 'assistant', author, animate: false, content: 'Thirty days.', replyToMessageId: again, timestamp: at(103) });
    activity[again] = [step(4, { action: 'click', target: 'Returns' }, { title: 'Returns' }, again)];
  }
  return { messages, activity, pending: new Map(stage === 'live' ? [[`${asked}-turn`, asked]] : []) };
}
type Data = ReturnType<typeof chat>;

function Pane({ bot, data, expose }: { bot: string; data: Data; expose: (el: HTMLDivElement) => void }) {
  const scroll = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const chatStream = useChatStream();
  const controller = useChatScrollLock({ botId: bot, scrollContainerRef: scroll, liveTurn: data.pending.size > 0 });
  const jobs = useBackgroundJobsPane(scroll, (card) => { controller.noteUserScrollIntent(); scroll.current!.scrollTop = landingScrollTop(card, scroll.current!); });
  useLayoutEffect(() => expose(scroll.current!));
  return <BackgroundJobsPaneContext.Provider value={jobs}><div className="chat-history-pane" style={{ height: '100%', display: 'flex', flexDirection: 'column', position: 'relative' }}><MessageList
    messages={data.messages} activityForMessage={data.activity} selectedBotPendingTurns={data.pending}
    hasMore={false} oldestTimestamp={null} isLoading={false} isLoadingHistory={false}
    isLoadingOlder={false} isLoadingActivity={false} historyPrimed activityError={null}
    activeStreamingMessageId={null} selectedBot={bot} selectedBotAuthor={author} selectedUser="fixture-user" colorMap={{}} isAgentBot messageBottomInset={0}
    scrollContainerRef={scroll} messagesEndRef={end} chatStream={chatStream}
    handleScroll={controller.handleScroll} restoreLockedAnchor={controller.restoreLockedAnchor}
    handleUserScrollIntent={controller.noteUserScrollIntent} loadOlderMessages={noop} handleDeleteMessage={noop}
    handleAbortTurn={noop} handleAbortAgent={noop} setIsLoading={noop} openLightbox={noop} sessionId={null} /></div></BackgroundJobsPaneContext.Provider>;
}

async function withChat<T>(stage: Parameters<typeof chat>[1], run: (tools: {
  el: () => HTMLDivElement; show: (stage: Parameters<typeof chat>[1]) => void; scroll: (by: number) => Promise<void>;
  card: () => HTMLElement | null; small: () => boolean; until: (ready: () => boolean) => Promise<boolean>;
}) => Promise<T>): Promise<T> {
  const bot = `browse-fixture-${crypto.randomUUID()}`;
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;inset:0;z-index:40;background:#0f172a;color:white;';
  document.body.append(host);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const root = createRoot(host);
  let el!: HTMLDivElement;
  const show = (next: Parameters<typeof chat>[1]) => {
    const data = chat(bot, next);
    useChatStore.getState().setMessages(bot, data.messages);
    flushSync(() => root.render(<MemoryRouter><QueryClientProvider client={client}><PreferencesProvider><VoiceCallProvider><ChatStreamProvider>
      <Pane bot={bot} data={data} expose={(v) => { el = v; }} /></ChatStreamProvider></VoiceCallProvider></PreferencesProvider></QueryClientProvider></MemoryRouter>));
  };
  const card = () => host.querySelector<HTMLElement>('[data-scroll-anchor^="browse:"]');
  try {
    show(stage);
    await wait(900);
    return await run({
      el: () => el, show, card, small: () => card()?.dataset.browseSmall === 'true',
      scroll: async (by) => {
        el.dispatchEvent(new WheelEvent('wheel', { deltaY: by, bubbles: true }));
        el.scrollTop += by;
        await wait(60);
      },
      until: async (ready) => { for (let i = 0; i < 60 && !ready(); i++) await wait(50); return ready(); },
    });
  } finally {
    flushSync(() => root.unmount());
    host.remove();
    // Only the isolated test bucket; never touch a real bot's messages.
    useChatStore.setState((state) => { const bots = { ...state.bots }; delete bots[bot]; return { bots }; });
  }
}

const top = (el: Element) => el.getBoundingClientRect().top;
const shot = (label: string) => (window as { __shot?: (label: string) => Promise<void> }).__shot?.(label);
const gap = (el: HTMLElement) => el.scrollHeight - el.clientHeight - el.scrollTop;

export async function verifyBrowseSession() {
  const results: { name: string; ok: boolean }[] = [];
  const check = (name: string, ok: boolean, seen?: unknown) => results.push({ name: ok || seen === undefined ? name : `${name} (${JSON.stringify(seen)})`, ok });

  await withChat('live', async ({ el, show, card, small, until }) => {
    const box = card();
    check('three calls are one card, big while the browser is in use', !!box && !small() && el().querySelectorAll('.tool-card').length === 1, box?.outerHTML.slice(0, 200));
    if (!box) return;
    check('it fits its column', box.scrollWidth <= box.clientWidth && el().scrollWidth <= el().clientWidth);
    const targets = [...box.querySelectorAll('button')].map((button) => button.getBoundingClientRect().height);
    check('its buttons are tall enough to tap', targets.every((height) => height >= 43.5), targets);
    await shot('live');
    show('done');
    check('following the chat, it shrinks when the reply ends', await until(small));
    await wait(300);
    check('and the chat stays at its end', gap(el()) <= 2, gap(el()));
  });

  await withChat('live', async ({ el, show, scroll, card, small, until }) => {
    await scroll(-90);
    const before = card() ? top(card()!) : NaN;
    show('done');
    let moved = 0;
    for (let i = 0; i < 40; i++) { await frame(); moved = Math.max(moved, Math.abs(top(card()!) - before)); }
    check('scrolled up with the card on screen, nothing moves when the reply ends', moved <= 1, moved);
    check('and it stays big while it is seen', !small());
    // Past the card, reading the answer.
    for (let i = 0; i < 30 && card() && card()!.getBoundingClientRect().bottom > top(el()) - 40; i++) await scroll(60);
    const line = [...el().querySelectorAll('p')].find((p) => top(p) > top(el()) + 200 && p.textContent?.startsWith('Paragraph'));
    if (!line) { check('a line of the answer is on screen', false); return; }
    const height = card()!.offsetHeight;
    const was = top(line);
    let drift = 0;
    for (let i = 0; i < 90; i++) { await frame(); drift = Math.max(drift, Math.abs(top(line) - was)); }
    check('out of view it shrinks', await until(small) && card()!.offsetHeight < height, [height, card()?.offsetHeight]);
    check('and the line being read stays where it is', drift <= 1, drift);
  });

  await withChat('done', async ({ el, scroll, card, small, until }) => {
    for (let i = 0; i < 60 && (!card() || top(card()!) < top(el()) + 60); i++) await scroll(-120);
    check('opened later, it is small at once', small());
    const box = card();
    if (!box) return;
    const steps = [...box.querySelectorAll<HTMLElement>('button')].find((button) => button.textContent?.startsWith('3 steps'));
    const viewer = () => document.querySelector<HTMLElement>('[data-browse-viewer]');
    box.querySelector<HTMLElement>('button[aria-label^="Open the last picture"]')?.click();
    check('its thumbnail opens full screen', await until(() => !!viewer()?.querySelector('img')) && viewer()!.textContent!.includes('Ended'), viewer()?.textContent);
    await shot('viewer');
    viewer()?.querySelector<HTMLElement>('[aria-label="Close full screen"]')?.click();
    check('and closes', await until(() => !viewer()));
    await shot('small');
    const from = top(box);
    flushSync(() => steps?.click());
    await wait(400);
    await shot('steps');
    check('its steps open in place', box.querySelectorAll('[aria-current]').length === 1 && Math.abs(top(box) - from) <= 1, top(box) - from);
  });

  await withChat('later', async ({ el, card, until }) => {
    const link = el().querySelector<HTMLElement>('[data-browse-link]');
    check('browsing on in a later reply leaves a link', link?.textContent?.includes('Step 4') ?? false, link?.textContent);
    link?.click();
    check('which goes to the card and opens that step', await until(() => {
      const box = card();
      return !!box && top(box) >= top(el()) - 1 && top(box) < el().getBoundingClientRect().bottom && !!box.textContent?.includes('Step 4 of 4');
    }), card() && [top(card()!), card()!.textContent]);
    await shot('jumped');
  });
  return results;
}
