// TASK-3749 regression: a message with an image or file moves the chat once, when
// it is sent. The composer used to keep the image until the upload finished, then
// shrink, and the whole conversation slid down with it.
// Run against dev Vite (sends and uploads are faked in the page) at 1440 and 390:
// await (await import('/src/app/chat/viewport/imageSendStays.browser.tsx')).verifyImageSendStays()
import React, { useLayoutEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import MessageList from '../MessageList';
import StandaloneComposer from '../StandaloneComposer';
import { ChatStreamProvider, useChatStream } from '../stream/ChatStreamContext';
import { useChatStore, type Message } from '../useChatStore';
import { useChatUiStore } from '../useChatUiStore';
import { canonicalMessageAuthor } from '../messageAuthor';
import { useChatScrollLock } from './useChatScrollLock';
import { BOTS_QUERY_KEY } from '@/lib/useBots';
import { PreferencesProvider } from '@/lib/preferences';
import { VoiceCallProvider } from '@/app/VoiceCallContext';

const noop = () => {};
/** After the frame is painted, so only what a person sees is sampled. */
const painted = () => new Promise<void>(resolve => requestAnimationFrame(() => {
  const channel = new MessageChannel();
  channel.port1.onmessage = () => resolve();
  channel.port2.postMessage(null);
}));
const frames = async (count: number) => { for (let i = 0; i < count; i++) await painted(); };
const author = canonicalMessageAuthor('bot', 'first-fixture');
const TEXT = 'Look at this one.';
const history: Message[] = Array.from({ length: 24 }, (_, i) => ({
  id: `old-${i}`, role: i % 2 ? 'assistant' : 'user', content: `Earlier message ${i}`, animate: false,
  timestamp: new Date(Date.UTC(2026, 10, 1, 15, i)).toISOString(),
  ...(i % 2 ? { author, replyToMessageId: `old-${i - 1}` } : {}),
}));

function Fixture({ bot, expose }: { bot: string; expose: (el: HTMLDivElement) => void }) {
  const scroll = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const messages = useChatStore(s => s.bots[bot].messages);
  const chatStream = useChatStream();
  const controller = useChatScrollLock({ botId: bot, scrollContainerRef: scroll, liveTurn: false });
  useLayoutEffect(() => expose(scroll.current!));
  return <div style={{ height: '100%', display: 'flex', flexDirection: 'column', position: 'relative' }}><MessageList
    messages={messages} activityForMessage={{}} selectedBotPendingTurns={new Map()}
    hasMore={false} oldestTimestamp={null} isStreaming={false} isLoading={false} isLoadingHistory={false}
    isLoadingOlder={false} isLoadingActivity={false} historyPrimed activityError={null}
    activeStreamingMessageId={null} selectedBot={bot}
    selectedBotAuthor={author} selectedUser="fixture-user" colorMap={{}} isAgentBot messageBottomInset={0}
    scrollContainerRef={scroll} messagesEndRef={end} chatStream={chatStream}
    handleScroll={controller.handleScroll} restoreLockedAnchor={controller.restoreLockedAnchor}
    handleUserScrollIntent={controller.noteUserScrollIntent} loadOlderMessages={noop} handleDeleteMessage={noop}
    handleAbortTurn={noop} handleAbortAgent={noop} setIsStreaming={noop} setIsLoading={noop} openLightbox={noop} sessionId={null} />
    <div data-fixture-composer style={{ flexShrink: 0 }}><StandaloneComposer selectedBot={bot} selectedUser="fixture-user" showStreamingVoiceButton={false} showCallControls={false} /></div></div>;
}

async function picture(): Promise<File> {
  const canvas = document.createElement('canvas');
  canvas.width = 320; canvas.height = 240;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#2f6f9f'; ctx.fillRect(0, 0, 320, 240);
  const blob = await new Promise<Blob>(resolve => canvas.toBlob(b => resolve(b!), 'image/png'));
  return new File([blob], 'picture.png', { type: 'image/png' });
}

type Sample = { bubble: number | null; earlier: number | null; bubbleHeight: number; composer: number };

async function run(files: File[], uploadStatus: 200 | 500) {
  const bot = `image-fixture-${crypto.randomUUID()}`;
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#0f172a;color:white;';
  document.body.append(host);
  useChatStore.getState().setMessages(bot, history);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  client.setQueryData(BOTS_QUERY_KEY, [{ slug: bot, name: 'Fixture', tags: [], agent_backend: 'claude-code', include_in_global_search: true }]);
  const realFetch = window.fetch;
  const thumb = URL.createObjectURL(await picture());
  let uploads = 0;
  let sends = 0;
  let uploaded = false;
  window.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (init?.method === 'POST' && url.pathname === '/api/chat/uploads') {
      uploads++;
      const isFile = init.body instanceof FormData;
      const file = isFile ? (init.body as FormData).get('file') as File : null;
      await new Promise(resolve => setTimeout(resolve, 300));
      uploaded = true;
      if (uploadStatus !== 200) return Response.json({ detail: 'The upload was refused' }, { status: uploadStatus });
      return Response.json({ asset_id: `asset-${crypto.randomUUID()}`, kind: file ? 'file' : 'image', sha256: 'x',
        mime_type: file?.type ?? 'image/png', width: file ? null : 320, height: file ? null : 240,
        size_bytes: file?.size ?? 900, filename: file?.name, urls: { original: thumb, thumb } });
    }
    if (init?.method === 'POST' && url.pathname === '/api/chat') { sends++; return new Response(new ReadableStream()); }
    if (url.pathname === '/api/chat/turn-logs') return Response.json({ turns: [] });
    return realFetch(input, init);
  };
  const root = createRoot(host);
  let pane!: HTMLDivElement;
  const samples: Sample[] = [];
  try {
    flushSync(() => root.render(<MemoryRouter><QueryClientProvider client={client}><PreferencesProvider><VoiceCallProvider><ChatStreamProvider>
      <Fixture bot={bot} expose={el => { pane = el; }} /></ChatStreamProvider></VoiceCallProvider></PreferencesProvider></QueryClientProvider></MemoryRouter>));
    const picker = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    const transfer = new DataTransfer();
    files.forEach(file => transfer.items.add(file));
    picker.files = transfer.files;
    picker.dispatchEvent(new Event('change', { bubbles: true }));
    useChatUiStore.getState().setDraft(bot, TEXT);
    const composer = host.querySelector<HTMLElement>('[data-fixture-composer]')!;
    const attached = () => composer.querySelectorAll('[data-attachment-kind]').length;
    for (let i = 0; i < 120 && attached() < files.length; i++) await painted();
    await frames(20);
    const before = attached();
    const known = new Set(history.map(m => m.id));
    composer.querySelector<HTMLButtonElement>('[aria-label="Send message"]')!.click();
    for (let i = 0, after = 0; i < 240 && after < 45; i++) {
      await painted();
      if (uploaded) after++;
      const bubble = [...pane.querySelectorAll<HTMLElement>('[data-msg-id]')].find(el => !known.has(el.dataset.msgId!) && el.textContent!.includes(TEXT));
      const earlier = pane.querySelector('[data-msg-id="old-23"]');
      samples.push({ bubble: bubble ? Math.round(bubble.getBoundingClientRect().top) : null, bubbleHeight: bubble?.offsetHeight ?? 0,
        earlier: earlier && Math.round(earlier.getBoundingClientRect().top), composer: composer.offsetHeight });
    }
    return { samples, before, left: attached(), draft: useChatUiStore.getState().byBot[bot]?.draft ?? '', uploads, sends };
  } finally {
    window.fetch = realFetch;
    flushSync(() => root.unmount()); client.clear(); host.remove(); URL.revokeObjectURL(thumb);
    useChatStore.setState(s => { const bots = { ...s.bots }; delete bots[bot]; return { bots }; });
    useChatUiStore.setState(s => { const byBot = { ...s.byBot }; delete byBot[bot]; return { byBot }; });
  }
}

export async function verifyImageSendStays() {
  const text = new File(['one line of notes'], 'notes.txt', { type: 'text/plain' });
  const image = await run([await picture()], 200);
  const mixed = await run([await picture(), text], 200);
  const refused = await run([await picture(), text], 500);
  /** From the first paint with the bubble on, neither it nor the text above moves. */
  const still = ({ samples, before, left, draft, sends }: Awaited<ReturnType<typeof run>>) => {
    const from = samples.findIndex(s => s.bubble !== null);
    const seen = samples.slice(from);
    return from >= 0 && before > 0 && left === 0 && draft === '' && sends === 1
      && (['bubble', 'earlier', 'bubbleHeight', 'composer'] as const).every(key => new Set(seen.map(s => s[key])).size === 1);
  };
  const last = refused.samples.at(-1)!;
  const checks = {
    imageSendMovesOnce: still(image),
    imageAndFileSendMovesOnce: still(mixed),
    refusedUploadReturnsEverything: refused.samples.some(s => s.bubble !== null) && last.bubble === null
      && refused.sends === 0 && refused.left === refused.before && refused.draft === TEXT,
  };
  const phases = (s: Sample[]) => s.filter((x, i) => i === 0 || JSON.stringify(x) !== JSON.stringify(s[i - 1]));
  const report = (r: Awaited<ReturnType<typeof run>>) => ({ ...r, samples: phases(r.samples) });
  return { width: window.innerWidth, ok: Object.values(checks).every(Boolean), checks,
    image: report(image), mixed: report(mixed), refused: report(refused) };
}
