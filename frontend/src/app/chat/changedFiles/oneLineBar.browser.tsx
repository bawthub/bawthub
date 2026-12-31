// TASK-5030: the changes bar is one line whenever every repository fits on it
// whole, and two lines otherwise. Counts changing while a reply runs never flip
// it back and forth.
// Run: node scripts/browser-checks/run.mjs one-line-bar
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ChangedFilesDock from './ChangedFilesDock';
import type { ChangedFilesSummary } from './types';
import { ChatStreamProvider } from '../stream/ChatStreamContext';
import { useChatStore, type Message } from '../useChatStore';
import { PreferencesProvider } from '@/lib/preferences';
import { VoiceCallProvider } from '@/app/VoiceCallContext';

type Group = [name: string, files: number, additions: number, deletions: number];
const FOUR: Group[] = [['work', 8, 78, 3], ['revision', 1, 1, 1], ['fold', 1, 3, 3], ['v5', 1, 6, 5]];
const LONG: Group[] = [['a-repository-with-quite-a-long-name-indeed', 12, 1480, 322], ['docs', 1, 3, 0]];
// Dock widths: a phone, a split-screen pane, an unfolded phone or a computer.
const CASES: { name: string; width: number; groups: Group[]; oneLine: boolean; shown: number }[] = [
  { name: 'phone, one group', width: 374, groups: [['work', 1, 26, 8]], oneLine: true, shown: 1 },
  { name: 'phone, four groups', width: 374, groups: FOUR, oneLine: false, shown: 2 },
  { name: 'split pane, one group', width: 460, groups: [['work', 1, 26, 8]], oneLine: true, shown: 1 },
  { name: 'split pane, four groups', width: 460, groups: FOUR, oneLine: false, shown: 3 },
  { name: 'wide, one group', width: 768, groups: [['work', 1, 26, 8]], oneLine: true, shown: 1 },
  { name: 'wide, four groups', width: 768, groups: FOUR, oneLine: true, shown: 4 },
  { name: 'wide, long name', width: 768, groups: LONG, oneLine: true, shown: 2 },
  { name: 'split pane, long name', width: 460, groups: LONG, oneLine: false, shown: 1 },
];
const TURN = 'bar-turn';
const PROMPT: Message = { id: 'bar-user', role: 'user', content: 'Fixture only', timestamp: '2026-11-01T15:00:00Z', animate: false };
const NONE: ChangedFilesSummary = { turn_id: '', turn_ids: [], total_files: 0, total_additions: 0, total_deletions: 0, files: [] };
const frames = async (count: number) => { for (let i = 0; i < count; i++) await new Promise(requestAnimationFrame); };

function summary(groups: Group[]): ChangedFilesSummary {
  const files = groups.flatMap(([name, count, additions, deletions]) => Array.from({ length: count }, (_, i) => ({
    turn_id: TURN, repo_key: name, repo_label: name, path: `src/file${i}.ts`, change_kind: 'modified' as const,
    additions: i ? 0 : additions, deletions: i ? 0 : deletions, binary: false, truncated: false, has_content: true,
    in_repo: true, commit_state: 'pending' as const,
  })));
  const sum = (key: 'additions' | 'deletions') => files.reduce((total, file) => total + file[key], 0);
  return { turn_id: TURN, total_files: files.length, total_additions: sum('additions'), total_deletions: sum('deletions'), files };
}

export async function verifyOneLineBar() {
  const bot = `bar-fixture-${crypto.randomUUID()}`;
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;inset:0 auto auto 0;z-index:2147483647;background:#0f172a;color:white;';
  document.body.append(host);
  const store = useChatStore.getState();
  store.setMessages(bot, [PROMPT]);
  let current = NONE;
  const show = (groups: Group[]) => { current = summary(groups); store.setLiveChangedFiles(bot, TURN, current, Date.now()); };
  const realFetch = window.fetch;
  window.fetch = (input, init) => String(input).includes('/turn-changed-files/uncommitted?') && String(input).includes(bot)
    ? Promise.resolve(new Response(JSON.stringify({ summary: NONE })))
    : String(input).startsWith('/api/chat/turn-logs?') && String(input).includes(bot)
    ? Promise.resolve(new Response(JSON.stringify({ turns: [{ id: TURN, changed_files: current }] })))
    : realFetch(input, init);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const root = createRoot(host);
  const bar = () => host.querySelector<HTMLElement>('[data-changed-files-dock]')!;
  const read = () => {
    const track = bar().querySelector<HTMLElement>('[data-changed-files-repos]')!;
    const texts = [...track.querySelectorAll<HTMLElement>('[data-repo-text]')];
    const buttons = [...bar().querySelectorAll<HTMLElement>('button')];
    return {
      shown: texts.length,
      oneLine: texts.every((text) => getComputedStyle(text).flexDirection === 'row'),
      height: bar().offsetHeight,
      tap: Math.min(...buttons.map((button) => button.offsetHeight)),
      cut: texts.some((text) => (text.children[0] as HTMLElement).scrollWidth > (text.children[0] as HTMLElement).clientWidth),
      spills: track.scrollWidth > track.clientWidth,
    };
  };
  const results: { name: string; ok: boolean; detail: unknown }[] = [];
  try {
    show(FOUR);
    flushSync(() => root.render(<MemoryRouter><QueryClientProvider client={client}><PreferencesProvider><VoiceCallProvider><ChatStreamProvider>
      <ChangedFilesDock botId={bot} userId="fixture-user" sessionId={null} messages={[PROMPT]} away={false} />
    </ChatStreamProvider></VoiceCallProvider></PreferencesProvider></QueryClientProvider></MemoryRouter>));
    await document.fonts.ready;
    for (const { name, width, groups, oneLine, shown } of CASES) {
      host.style.width = `${width}px`;
      show(groups);
      await frames(6);
      const got = read();
      results.push({ name, detail: got, ok: got.shown === shown && got.oneLine === oneLine && got.height === (oneLine ? 45 : 47)
        && got.tap >= 44 && !got.spills && (!got.cut || shown === 1) });
    }
    // Every width in turn, with counts gaining and losing a digit at each.
    let flips = 0, cut = 0;
    for (let width = 560; width <= 768; width += 4) {
      host.style.width = `${width}px`;
      await frames(2);
      let last: boolean | null = null, changes = 0;
      for (const additions of [99, 100, 99, 100, 99]) {
        show([['work', 8, additions, 3], ...FOUR.slice(1)]);
        await frames(2);
        const got = read();
        if (last !== null && last !== got.oneLine) changes++;
        if (got.cut || got.spills) cut++;
        last = got.oneLine;
      }
      if (changes > 1) flips++;
    }
    results.push({ name: 'changing counts never flip it back and forth', ok: flips === 0, detail: { flips } });
    results.push({ name: 'no name is cut at any width', ok: cut === 0, detail: { cut } });
    return results;
  } finally {
    root.unmount();
    host.remove();
    window.fetch = realFetch;
  }
}
