// TASK-3013 regression: "when a reply finishes, nothing already on screen moves".
// Run against dev Vite (no backend writes, every query disabled):
// await (await import('/src/app/chat/viewport/nothingMoves.browser.tsx')).verifyAllWidths()
// Widths: a four-pane pane (360, below the receipt's 26 rem wrap), phone and desktop.
// A followed (pinned-bottom) pane holds a tool-heavy live reply that changed
// files; the stream ends, and 200 ms later the turn commits with its saved
// changed files and stats. Until the commit nothing changes height; in the
// commit frame the reply may grow at most 24 px and never shrink; for 3 s after
// it nothing moves at all. The transcript's scrollHeight never decreases, and the bottom dock keeps one height.
import React, { useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import MessageList from '../MessageList';
import ChangedFilesDock from '../changedFiles/ChangedFilesDock';
import AgentHistoryLine from '../agentDock/AgentHistoryLine';
import { ChatStreamProvider, useChatStream } from '../stream/ChatStreamContext';
import { useChatStore, type Message } from '../useChatStore';
import { canonicalMessageAuthor } from '../messageAuthor';
import type { ToolActivityCall } from '../activity/agentActivity';
import type { ChangedFilesSummary } from '../changedFiles/types';
import { useChatScrollLock } from './useChatScrollLock';
import { useBottomStack } from './useBottomStack';
import { PreferencesProvider } from '@/lib/preferences';
import { VoiceCallProvider } from '@/app/VoiceCallContext';

const COMPOSER_HEIGHT = 90;
const DOCK_HEIGHT = 47;
const noop = () => {};
const frame = () => new Promise(requestAnimationFrame);
const author = canonicalMessageAuthor('bot', 'still-fixture');
const prompt: Message = { id: 'still-user', role: 'user', content: 'Fixture only', timestamp: '2026-11-01T15:00:00Z', animate: false };
const content = 'Before tool calls.\n\n' + 'After the completed tools.\n\n'.repeat(10);
const calls: ToolActivityCall[] = Array.from({ length: 12 }, (_, i) => ({
  key: `still-call-${i}`, toolUseId: `still-call-${i}`, turnId: 'still-turn', messageId: prompt.id!,
  createdAt: '2026-11-01T15:00:00Z', index: i + 1, iteration: 1, name: i % 3 ? 'Read' : 'Bash',
  arguments: { command: 'Read-only synthetic fixture command', path: '/fixture/sample.ts' },
  result: 'Synthetic output line\n'.repeat(8), status: 'completed', textOffset: 19,
}));
const files: ChangedFilesSummary = {
  turn_id: 'still-turn', total_files: 6, total_additions: 60, total_deletions: 12,
  files: Array.from({ length: 6 }, (_, i) => ({ turn_id: 'still-turn', repo_key: 'sample-repo', repo_label: 'sample-repo',
    path: `src/module${i}/file${i}.ts`, change_kind: 'modified', additions: 10, deletions: 2, binary: false, truncated: false,
    has_content: true, in_repo: true, commit_state: 'pending' as const })),
};
const history: Message[] = Array.from({ length: 30 }, (_, i) => ({ id: `still-history-${i}`, role: i % 2 ? 'assistant' : 'user',
  content: `Historical row ${i}.\n\n${'Existing content. '.repeat(16)}`, timestamp: `2026-11-01T14:${String(i).padStart(2, '0')}:00Z`, animate: false,
  // An earlier reply that changed files: under the old design the conversation card hopped off it at commit.
  ...(i === 29 ? { changedFiles: { ...files, turn_id: 'older-turn', files: files.files.map(f => ({ ...f, turn_id: 'older-turn' })) } } : {}) }));

type Api = { end: () => void; commit: () => void; container: HTMLDivElement };
function Fixture({ bot, expose }: { bot: string; expose: (api: Api) => void }) {
  const scroll = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const stack = useRef<HTMLDivElement>(null);
  useBottomStack(stack);
  const [completed, setCompleted] = useState(false);
  const messages = useChatStore(s => s.bots[bot].messages);
  const chatStream = useChatStream();
  const controller = useChatScrollLock({ botId: bot, scrollContainerRef: scroll, liveTurn: !completed });
  useLayoutEffect(() => expose({ container: scroll.current!, end: () => {
    // The stream ends (Stop disappears) before the saved reply arrives.
    useChatStore.getState().clearPartialResponse(bot, prompt.id!);
    setCompleted(true);
  }, commit: () => {
    const store = useChatStore.getState();
    store.upsertMessage(bot, { id: 'still-assistant', role: 'assistant', content, replyToMessageId: prompt.id,
      timestamp: '2026-11-01T15:01:00Z', completedAt: '2026-11-01T15:01:00Z', animate: false, author, model: 'fixture-model', changedFiles: files,
      tokenUsage: { input_tokens: 1000, output_tokens: 100, cache_read_tokens: 0, cache_creation_tokens: 0 } });
    store.clearPartialResponse(bot, prompt.id!);
    store.clearLiveChangedFiles(bot);
    setCompleted(true);
  } }));
  return <div className="chat-history-pane" style={{ height: 700, display: 'flex', flexDirection: 'column', position: 'relative' }}><MessageList
    messages={messages} activityForMessage={{ [prompt.id!]: calls }} selectedBotPendingTurns={completed ? new Map() : new Map([['still-turn', prompt.id!]])}
    hasMore={false} oldestTimestamp={null} isLoading={!completed} isLoadingHistory={false}
    isLoadingOlder={false} isLoadingActivity={false} historyPrimed activityError={null}
    activeStreamingMessageId={completed ? null : prompt.id!} selectedBot={bot}
    selectedBotAuthor={author} selectedUser="fixture-user" colorMap={{}} isAgentBot messageBottomInset={0}
    scrollContainerRef={scroll} messagesEndRef={end} chatStream={chatStream}
    handleScroll={controller.handleScroll} restoreLockedAnchor={controller.restoreLockedAnchor}
    handleUserScrollIntent={controller.noteUserScrollIntent} loadOlderMessages={noop} handleDeleteMessage={noop}
    handleAbortTurn={noop} handleAbortAgent={noop} setIsLoading={noop} openLightbox={noop} sessionId={null} />
    {controller.showScrollButton && <AgentHistoryLine botId={bot} bottomOffset={COMPOSER_HEIGHT} />}
    {/* The real nesting: the dock overlaps the transcript only as the stack's first row (useBottomStack). */}
    <div ref={stack} data-chat-bottom-stack="true" style={{ flexShrink: 0 }}><div><div className="mx-auto max-w-3xl">
      <ChangedFilesDock botId={bot} userId="fixture-user" sessionId={null} messages={messages} onCommit={async () => {}} away={controller.showScrollButton} />
      <div style={{ height: COMPOSER_HEIGHT }} /></div></div></div></div>;
}

export async function verifyNothingMoves(width = 1440) {
  const bot = `still-fixture-${crypto.randomUUID()}`;
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;inset:0 auto auto 0;width:${width}px;z-index:2147483647;background:#0f172a;color:white;`;
  document.body.append(host);
  const store = useChatStore.getState();
  store.setMessages(bot, [...history, prompt]);
  store.setPartialResponse(bot, prompt.id!, content);
  store.setLiveChangedFiles(bot, 'still-turn', files, Date.now());
  // The dock's turn-logs hydration treats the server as the source of active
  // turns and would drop the fixture's live files; answer it with the fixture turn.
  const realFetch = window.fetch;
  let live = true;
  // Likewise the conversation's pending files: a server that hasn't seen this turn yet.
  const none: ChangedFilesSummary = { turn_id: '', turn_ids: [], total_files: 0, total_additions: 0, total_deletions: 0, files: [] };
  window.fetch = (input, init) => String(input).includes('/turn-changed-files/uncommitted?') && String(input).includes(bot)
    ? Promise.resolve(new Response(JSON.stringify({ summary: none })))
    : String(input).startsWith('/api/chat/turn-logs?') && String(input).includes(bot)
    ? Promise.resolve(new Response(JSON.stringify({ turns: live ? [{ id: 'still-turn', changed_files: files }] : [] })))
    : realFetch(input, init);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const root = createRoot(host);
  let api!: Api;
  flushSync(() => root.render(<MemoryRouter><QueryClientProvider client={client}><PreferencesProvider><VoiceCallProvider><ChatStreamProvider>
    <Fixture bot={bot} expose={v => { api = v; }} /></ChatStreamProvider></VoiceCallProvider></PreferencesProvider></QueryClientProvider></MemoryRouter>));
  for (let i = 0; i < 30; i++) await frame();
  api.container.scrollTop = api.container.scrollHeight;
  for (let i = 0; i < 10; i++) await frame();
  const reply = () => {
    const rows = [...api.container.querySelectorAll<HTMLElement>('[data-index]')];
    return rows.sort((a, b) => +a.dataset.index! - +b.dataset.index!).at(-1)!;
  };
  const dock = () => host.querySelector<HTMLElement>('[data-changed-files-dock]')?.offsetHeight ?? 0;
  const sample = () => ({ reply: reply().offsetHeight, scrollHeight: api.container.scrollHeight, dock: dock(),
    gap: api.container.scrollHeight - api.container.clientHeight - api.container.scrollTop });
  // Per-child heights of the reply, so a failure names what grew.
  const kids = () => {
    let el: HTMLElement = reply();
    while (el.children.length === 1) el = el.children[0] as HTMLElement;
    return [...el.children as HTMLCollectionOf<HTMLElement>]
      .map(c => `${c.tagName.toLowerCase()}.${String(c.className).split(' ').slice(0, 2).join('.')}:${c.offsetHeight}:${(c.textContent ?? '').slice(0, 50)}`);
  };
  const before = sample();
  const kidsBefore = kids();
  // TASK-3082: the running receipt's reserved line holds facts, never a blank band.
  const liveFacts = [...host.querySelectorAll<HTMLElement>('[data-turn-stats]')].at(-1)?.innerText.trim() ?? '';
  // Pixels from the receipt's buttons to its facts line, and from that line to the changes bar.
  const box = (selector: string) => [...host.querySelectorAll<HTMLElement>(selector)].at(-1)?.getBoundingClientRect();
  const [copy, facts, bar] = [box('[data-turn-receipt] button[title="Copy message"]'), box('[data-turn-stats]'), box('[data-changed-files-dock]')];
  const spacing = copy && facts && bar ? { buttonsToBar: bar.top - copy.bottom, line: facts.height, lineToBar: bar.top - facts.bottom } : null;
  live = false;
  // Real finishes: the stream ends, ~200 ms later the saved reply mounts.
  flushSync(() => api.end());
  const samples = [sample()];
  const gapStart = performance.now();
  while (performance.now() - gapStart < 200) { await frame(); samples.push(sample()); }
  const endSamples = samples.length;
  flushSync(() => api.commit());
  samples.push(sample());
  const commitFrame = samples.length - 1;
  const t0 = performance.now();
  while (performance.now() - t0 < 3000) { await frame(); samples.push(sample()); }
  // After the commit frame nothing may move at all: a late step is the
  // "jump and back" / trailing +20 px Nyx measured on dev.
  const lateSteps = samples.slice(commitFrame + 1).map((s, i) => s.scrollHeight - samples[commitFrame + i].scrollHeight).filter(d => d !== 0);
  let shrank = 0; let scrollDrops = 0;
  for (let i = 1; i < samples.length; i++) {
    if (samples[i].reply < samples[i - 1].reply) shrank++;
    if (samples[i].scrollHeight < samples[i - 1].scrollHeight) scrollDrops++;
  }
  const growth = samples.at(-1)!.reply - before.reply;
  const checks = {
    liveLineFilled: liveFacts.length > 0,
    // 8 px transcript padding + the 12/16 px end marker; more means leftover dock clearance.
    lineSitsAboveBar: spacing != null && spacing.lineToBar >= 8 && spacing.lineToBar <= 26,
    replyGrowthWithin24: Math.abs(growth) <= 24,
    replyNeverShrinks: shrank === 0 && samples[0].reply >= before.reply,
    // The typing/live row holds its height from stream end until the reply mounts.
    steadyUntilCommit: samples.slice(0, endSamples).every(s => s.scrollHeight === before.scrollHeight && s.reply === before.reply),
    nothingAfterCommit: lateSteps.length === 0,
    scrollHeightNeverDrops: scrollDrops === 0 && samples[0].scrollHeight >= before.scrollHeight,
    dockSteady: before.dock > 0 && samples.every(s => s.dock === before.dock),
    pinned: samples.every(s => Math.abs(s.gap) <= 1),
  };
  const kidsAfter = kids();
  flushSync(() => root.unmount()); client.clear(); host.remove(); window.fetch = realFetch;
  useChatStore.setState(s => { const bots = { ...s.bots }; delete bots[bot]; return { bots }; });
  useChatStore.getState().clearLiveChangedFiles(bot);
  return { width, ok: Object.values(checks).every(Boolean), checks, spacing, liveFacts, growth, before, after: samples.at(-1), drops: { shrank, scrollDrops }, lateSteps, commitFrame, series: samples.map(s => `${s.reply}/${s.scrollHeight}`).filter((v, i, a) => v !== a[i - 1]).join(" "), kidsBefore, kidsAfter };
}

// TASK-3085: a background agent starting and ending after the reply puts the
// agents segment on the dock line and takes it off again. Pinned stays pinned;
// a reader scrolled up keeps the row they read at the same place on screen.
export async function verifyAgentLine(width = 1440, scrolledUp = false) {
  const bot = `still-agents-${crypto.randomUUID()}`;
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;inset:0 auto auto 0;width:${width}px;z-index:2147483647;background:#0f172a;color:white;`;
  document.body.append(host);
  useChatStore.getState().setMessages(bot, [...history, prompt]);
  // No changed-files dock here, whatever the server says: the agent line must
  // be what brings the dock line up and takes it away.
  const realFetch = window.fetch;
  window.fetch = (input, init) => String(input).includes('/turn-changed-files/uncommitted?') && String(input).includes(bot)
    ? Promise.resolve(new Response('{}', { status: 500 })) : realFetch(input, init);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const root = createRoot(host);
  let api!: Api;
  flushSync(() => root.render(<MemoryRouter><QueryClientProvider client={client}><PreferencesProvider><VoiceCallProvider><ChatStreamProvider>
    <Fixture bot={bot} expose={v => { api = v; }} /></ChatStreamProvider></VoiceCallProvider></PreferencesProvider></QueryClientProvider></MemoryRouter>));
  for (let i = 0; i < 20; i++) await frame();
  flushSync(() => api.commit());
  for (let i = 0; i < 20; i++) await frame();
  // A reader's own scroll, or the pane would follow the bottom again.
  if (scrolledUp) api.container.dispatchEvent(new WheelEvent('wheel', { deltaY: -400, bubbles: true }));
  api.container.scrollTop = scrolledUp ? Math.round(api.container.scrollHeight / 2) : api.container.scrollHeight;
  for (let i = 0; i < 10; i++) await frame();
  const anchor = () => {
    const box = api.container.getBoundingClientRect();
    const rows = [...api.container.querySelectorAll<HTMLElement>('[data-index]')];
    // A reply can be taller than the pane, so no row need fit whole: watch the one filling it.
    return rows.find(el => { const r = el.getBoundingClientRect(); return r.top >= box.top && r.bottom <= box.bottom; })
      ?? rows.find(el => { const r = el.getBoundingClientRect(); return r.top < box.bottom && r.bottom > box.top; })!;
  };
  const watched = anchor();
  const sample = () => ({ anchorTop: Math.round(watched.getBoundingClientRect().top),
    gap: api.container.scrollHeight - api.container.clientHeight - api.container.scrollTop,
    height: api.container.scrollHeight,
    // Space between the last row (its footer included) and the dock line.
    clear: (host.querySelector('[data-changed-files-dock]')?.getBoundingClientRect().top ?? Infinity)
      - Math.max(...[...api.container.querySelectorAll('[data-index]')].map(el => el.getBoundingClientRect().bottom)),
    dock: !!host.querySelector('[data-changed-files-dock]'), line: !!host.querySelector('[data-agent-dock-toggle]') });
  const agent: ToolActivityCall = { key: 'still-agent', toolUseId: 'still-agent', turnId: 'still-turn', messageId: prompt.id!,
    createdAt: new Date().toISOString(), index: 99, iteration: 1, name: 'Agent', arguments: { description: 'Background fixture agent' },
    result: null, status: 'pending' };
  const setAgent = (call: ToolActivityCall) => useChatStore.setState(s => ({ bots: { ...s.bots,
    [bot]: { ...s.bots[bot], activityByMessageId: { ...s.bots[bot].activityByMessageId, [prompt.id!]: [call] } } } }));
  const before = sample();
  const samples = [before];
  flushSync(() => setAgent(agent));
  for (let i = 0; i < 40; i++) { await frame(); samples.push(sample()); }
  const shown = samples.at(-1)!.line;
  flushSync(() => setAgent({ ...agent, status: 'completed', durationMs: 1000 }));
  for (let i = 0; i < 40; i++) { await frame(); samples.push(sample()); }
  const checks = {
    startsWithoutLine: !before.dock,
    lineAppeared: shown,
    lineGone: !samples.at(-1)!.line,
    // TASK-3775: a reader scrolled up never moves. A pinned pane makes room for
    // the dock so it never covers the last footer, and gives it all back.
    transcriptMovesOnlyForLine: samples.every(x => x.anchorTop === before.anchorTop - (!scrolledUp && x.dock ? DOCK_HEIGHT : 0)),
    footerClear: scrolledUp || samples.every(x => !x.line || x.clear >= 8),
    noSpaceWithoutLine: samples.at(-1)!.height === before.height,
  };
  flushSync(() => root.unmount()); client.clear(); host.remove(); window.fetch = realFetch;
  useChatStore.setState(s => { const bots = { ...s.bots }; delete bots[bot]; return { bots }; });
  return { width, scrolledUp, ok: Object.values(checks).every(Boolean), checks,
    series: samples.map(x => `${x.line ? 'L' : '-'}${x.anchorTop}/${x.gap}`).filter((v, i, a) => v !== a[i - 1]).join(' ') };
}

export const NOTHING_MOVES_WIDTHS = [360, 390, 1440] as const;
export async function verifyAllWidths() {
  const results: { ok: boolean }[] = [];
  for (const width of NOTHING_MOVES_WIDTHS) {
    results.push(await verifyNothingMoves(width));
    results.push(await verifyAgentLine(width, false), await verifyAgentLine(width, true));
  }
  return { ok: results.every(r => r.ok), results };
}
