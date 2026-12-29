// TASK-4625: what a finished reply left running is listed right under it.
// Real event handlers drive it: the list appears once only that work holds the
// turn open, a row goes when its job ends, a tap lands on the job's card, and
// the composer's chip takes over only while the list is off screen. Queued
// messages below stay put for a following reader, and a reader who scrolled
// away keeps their line.
// Run: node scripts/browser-checks/run.mjs background-job-list
import React, { useLayoutEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ChatPaneBotContext } from './chatPaneBot';
import MessageList from './MessageList';
import ComposerTurnStatus from './ComposerTurnStatus';
import { ChatStreamProvider, useChatStream } from './stream/ChatStreamContext';
import { useChatStore, type Message } from './useChatStore';
import { canonicalMessageAuthor } from './messageAuthor';
import { handleTurnStart } from './commitServerOriginatedTurn';
import { handleTurnComplete } from './useUnifiedEventStream';
import { handleInterBotDelivery } from './unifiedInterBotDeliveryHandler';
import { handleToolEnd, handleToolStart } from './unifiedToolEventHandlers';
import { handleSubagentDone, handleSubagentStarted } from './unifiedSubagentHandlers';
import { clearBotLiveUpstreamStatus, publishLiveUpstreamStatus } from './status/liveUpstreamStatus';
import type { InterBotDeliveryEvent, ToolEndEvent, ToolStartEvent, TurnCompleteEvent, TurnStartEvent } from './unifiedEventTypes';
import { useLiveTurnMessages } from './turns/liveTurns';
import { useTurnActive } from './turns/useTurnActive';
import { useStreamingBottomPin } from './useStreamingBottomPin';
import { useOrdinaryQueuedDeliveries } from './turns/ordinaryQueuedDeliveries';
import { BackgroundJobsPaneContext, useBackgroundJobsPane } from './viewport/backgroundJobsPane';
import { useBottomStack } from './viewport/useBottomStack';
import { useChatScrollLock } from './viewport/useChatScrollLock';
import { PreferencesProvider } from '@/lib/preferences';
import { VoiceCallProvider } from '@/app/VoiceCallContext';

const noop = () => {};
const frame = () => new Promise(requestAnimationFrame);
const sender = { entity_type: 'bot', entity_id: 'sender-fixture', display_name: 'Sender', color: 'violet', status: 'canonical' };
export const LONG_NAME = 'Rebuild the search index for every saved conversation, check the counts against the source tables, then write the comparison report to the shared folder';

type Api = { container: HTMLDivElement; controller: ReturnType<typeof useChatScrollLock> };
function Fixture({ bot, expose }: { bot: string; expose: (api: Api) => void }) {
  const scroll = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const stack = useRef<HTMLDivElement>(null);
  useBottomStack(stack);
  const messages = useChatStore(s => s.bots[bot].messages);
  const activity = useChatStore(s => s.bots[bot].activityByMessageId);
  const chatStream = useChatStream();
  const pending = useLiveTurnMessages(bot, null);
  const live = useTurnActive(bot, false);
  const controller = useChatScrollLock({ botId: bot, scrollContainerRef: scroll, liveTurn: live });
  const pane = useBackgroundJobsPane(scroll, controller.landOnCard);
  useStreamingBottomPin(live, controller.pinIfFollowing);
  useLayoutEffect(() => expose({ container: scroll.current!, controller }));
  return <ChatPaneBotContext.Provider value={bot}><BackgroundJobsPaneContext.Provider value={pane}><div className="chat-history-pane" style={{ height: '100%', display: 'flex', flexDirection: 'column', position: 'relative' }}><MessageList
    messages={messages} activityForMessage={activity} selectedBotPendingTurns={pending}
    hasMore={false} oldestTimestamp={null} isLoading={live} isLoadingHistory={false}
    isLoadingOlder={false} isLoadingActivity={false} historyPrimed activityError={null}
    activeStreamingMessageId={null} selectedBot={bot}
    selectedBotAuthor={canonicalMessageAuthor('bot', bot)} selectedUser="fixture-user" colorMap={{}} isAgentBot messageBottomInset={0}
    scrollContainerRef={scroll} messagesEndRef={end} chatStream={chatStream}
    handleScroll={controller.handleScroll} restoreLockedAnchor={controller.restoreLockedAnchor}
    handleUserScrollIntent={controller.noteUserScrollIntent} loadOlderMessages={noop} handleDeleteMessage={noop}
    handleAbortTurn={noop} handleAbortAgent={noop} setIsLoading={noop} openLightbox={noop} sessionId={null} />
    <div ref={stack} data-chat-bottom-stack style={{ flexShrink: 0 }}>
      <div data-fixture-composer style={{ position: 'relative', display: 'flex', alignItems: 'center', height: 64, padding: '0 16px', background: '#111827' }}>
        <ComposerTurnStatus botId={bot} draft="" active={live} /></div></div></div></BackgroundJobsPaneContext.Provider></ChatPaneBotContext.Provider>;
}

export interface FixtureJob { id: string; tool: 'Bash' | 'Agent'; name: string; /** Only the worker names it; the launch has no description. */ namedByWorker?: boolean }
export const JOBS: FixtureJob[] = [
  { id: 'index', tool: 'Bash', name: LONG_NAME, namedByWorker: true },
  { id: 'layout', tool: 'Agent', name: 'Check the phone layout' },
  { id: 'tests', tool: 'Bash', name: 'Run the tests' },
];

/** A pane on a running turn that launched `jobs` early in a long reply. */
export async function mountBackgroundJobs(jobs: FixtureJob[] = JOBS) {
  const bot = `jobs-fixture-${crypto.randomUUID()}`;
  const id = (name: string) => `${bot}-${name}`;
  const start = Date.now() / 1000 - 75;
  const base = { turn_id: id('turn'), trigger_message_id: id('ask'), bot_id: bot, user_id: 'fixture-user' };
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#0f172a;color:white;';
  document.body.append(host);
  const history: Message[] = Array.from({ length: 6 }, (_, i) => ({ id: id(`history-${i}`), role: i % 2 ? 'assistant' : 'user',
    content: `Earlier row ${i}.\n\n${'Existing content. '.repeat(16)}`, timestamp: start - 600 + i, animate: false }));
  useChatStore.getState().setMessages(bot, history);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  let api!: Api;
  let root = createRoot(host);
  const draw = () => flushSync(() => root.render(<MemoryRouter><QueryClientProvider client={client}><PreferencesProvider><VoiceCallProvider><ChatStreamProvider>
    <Fixture bot={bot} expose={v => { api = v; }} /></ChatStreamProvider></VoiceCallProvider></PreferencesProvider></QueryClientProvider></MemoryRouter>));
  const settle = async (frames = 30) => { for (let i = 0; i < frames; i++) await frame(); };
  const reply = Array.from({ length: 30 }, (_, i) => `Reply line ${i}.`).join('\n\n');

  draw();
  await settle();
  handleTurnStart({ ...base, _type: 'turn_start', assistant_message_id: id('reply'), role: 'user', content: 'Do the long jobs.', author: sender, session_id: null, ts: start } as unknown as TurnStartEvent);
  jobs.forEach((job, i) => {
    const tool = { ...base, _type: 'tool_event', tool_name: job.tool, call_id: id(job.id), tool_use_id: id(job.id), iteration: i + 1, provider: 'claude-code', ts: start + i, text_offset: 0 };
    handleToolStart({ ...tool, event: 'tool_start', arguments: job.tool === 'Bash'
      ? { command: `run ${job.id}`, ...(job.namedByWorker ? {} : { description: job.name }), run_in_background: true } : { description: job.name, prompt: 'Look at it.', run_in_background: true } } as ToolStartEvent);
    handleSubagentStarted({ ...base, _type: 'subagent_started', task_id: id(job.id), tool_use_id: id(job.id), description: job.name, ts: start + i });
    handleToolEnd({ ...tool, event: 'tool_end', result: 'Running in background.', ts: start + i + 0.1 } as unknown as ToolEndEvent);
  });
  useChatStore.getState().setPartialResponse(bot, id('ask'), reply);
  await settle();

  const rows = () => [...api.container.querySelectorAll<HTMLButtonElement>('.background-job')];
  return {
    bot, rows, settle,
    get container() { return api.container; },
    mode: () => api.controller.snapshotRef.current.mode,
    list: () => api.container.querySelector<HTMLElement>('[data-background-jobs]'),
    chip: () => host.querySelector<HTMLElement>('[data-fixture-composer] button')?.innerText ?? null,
    card: (job: string) => api.container.querySelector<HTMLElement>(`.tool-card[data-scroll-anchor*="${id(job)}"]`),
    row: (job: string) => rows().find(row => row.title === jobs.find(j => j.id === job)!.name),
    queued: () => api.container.querySelector<HTMLElement>(`[data-msg-id="${id('next')}"]`),
    wait: () => publishLiveUpstreamStatus({ botId: bot, turnId: id('turn'), userMessageId: id('ask'), phase: 'waiting_background', state: 'waiting_background',
      // One more than the rows: the server also counts what an agent launched.
      text: jobs.length > 1 ? `Waiting on ${jobs.length + 1} background tasks` : `Waiting on a background command: ${jobs[0]!.name}`, since: start + 30, updatedAt: start + 30 }),
    end: (job: string) => handleSubagentDone({ ...base, _type: 'subagent_done', task_id: id(job), tool_use_id: id(job), status: 'completed', summary: 'Done', ts: Date.now() / 1000 }),
    queue: () => handleInterBotDelivery({ _type: 'inter_bot_delivery', delivery_id: id('delivery'), status: 'QUEUED', sender_bot_id: 'sender-fixture', target_bot_id: bot, bot_id: bot,
      user_id: 'fixture-user', ordinary_chat: false, attempt_count: 0, revision: 1, ts: start + 40, wait_reason: { kind: 'turn_running', gate: null },
      held_message: { message_id: id('next'), user_id: 'fixture-user', session_id: null, text: "Message from bot 'sender-fixture': The next one.", author: sender } } as unknown as InterBotDeliveryEvent),
    finish: () => handleTurnComplete({ ...base, _type: 'turn_complete', assistant_message_id: id('reply'), session_id: null, status: 'completed', response_text: reply, ts: Date.now() / 1000 } as TurnCompleteEvent),
    /** A fresh pane over what the server already reported. */
    remount: async () => { flushSync(() => root.unmount()); root = createRoot(host); draw(); await settle(); },
    /** Scroll as a reader does, and wait out the gesture. */
    scrollTo: async (top: number) => {
      api.container.dispatchEvent(new WheelEvent('wheel', { deltaY: top - api.container.scrollTop, bubbles: true }));
      api.container.scrollTop = top;
      await new Promise(done => setTimeout(done, 600));
      await settle();
    },
    destroy: () => {
      flushSync(() => root.unmount()); client.clear(); host.remove();
      clearBotLiveUpstreamStatus(bot);
      useOrdinaryQueuedDeliveries.getState().retire(id('next'), id('delivery'));
      useChatStore.setState(s => { const bots = { ...s.bots }; delete bots[bot]; const activeTurnsByBot = { ...s.activeTurnsByBot }; delete activeTurnsByBot[bot]; return { bots, activeTurnsByBot }; });
    },
  };
}

const top = (el: Element | null | undefined) => el?.getBoundingClientRect().top ?? NaN;
const still = (before: number, el: Element | null | undefined) => Math.abs(top(el) - before) <= 1;

export async function verifyBackgroundJobList() {
  const checks: Record<string, boolean> = {};
  const chat = await mountBackgroundJobs();
  try {
    checks.notWhileWriting = chat.rows().length === 0;
    chat.wait();
    chat.queue();
    await chat.settle();
    checks.oneRowEach = chat.rows().length === 3;
    const box = chat.list()!.getBoundingClientRect();
    const pane = chat.container.getBoundingClientRect();
    checks.centered = Math.abs((box.left + box.right) / 2 - (pane.left + chat.container.clientWidth / 2)) <= 12;
    checks.oneLine = chat.rows().every(row => row.offsetHeight <= 44) && chat.rows()[0]!.offsetHeight === chat.rows()[1]!.offsetHeight;
    checks.clockRuns = /^1:\d\d$/.test(chat.rows()[0]!.querySelector('.background-job-time')!.textContent!);
    checks.aboveTheQueue = box.bottom <= top(chat.queued());
    checks.noChipBesideTheList = chat.chip() === null;

    // Following: a job ends, its row goes and the queue doesn't move.
    const queueTop = top(chat.queued());
    chat.end('tests');
    await chat.settle();
    checks.endedRowGoes = chat.rows().length === 2 && !chat.row('tests');
    checks.queueHoldsStill = still(queueTop, chat.queued()) && chat.mode() === 'following';

    await chat.remount();
    checks.backAfterReload = chat.rows().length === 2;

    // A tap lands on the card, under the bars, focused and with its whole name.
    chat.row('index')!.click();
    const landed = top(chat.card('index')) - top(chat.container);
    await chat.settle();
    const card = chat.card('index')!;
    checks.jumpLands = landed >= 0 && landed < 150 && still(landed + top(chat.container), card);
    checks.jumpFocuses = card.contains(document.activeElement);
    checks.wholeName = card.querySelector('[data-landed-name]')?.textContent === LONG_NAME;
    checks.nameFits = card.scrollWidth <= card.clientWidth + 1;
    checks.chipCountsTheRows = !!chat.chip()?.startsWith('Waiting on 2 jobs');

    // Reading further up: a job ends below and the page stays put.
    chat.end('layout');
    await chat.settle();
    checks.readerHoldsStill = still(landed + top(chat.container), card) && chat.rows().length === 1;

    checks.chipNamesTheLast = !!chat.chip()?.startsWith(`Waiting on: ${LONG_NAME.slice(0, 7)}`);

    await chat.scrollTo(chat.container.scrollHeight);
    checks.chipGoesWithListBack = chat.chip() === null;

    // Its end is never reported: nothing runs on past its turn.
    chat.finish();
    await chat.settle();
    checks.goneWithTheTurn = chat.rows().length === 0;
  } finally { chat.destroy(); }
  return { width: window.innerWidth, ok: Object.values(checks).every(Boolean), checks };
}
