import { Search } from "lucide-react";
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { toolsApi, type CompanionMoment } from "@/app/tools/api";
import { SegmentedControl } from "@/lib/ui/SegmentedControl";
import { inTab, recentTag, updateGroups, type CompanionMemoryData, type MemoryTab } from "../_lib/companionMemory";
import type { useCompanionMemory } from "../_lib/useCompanionMemory";
import MemoryRow, { type RowAction, type RowState } from "./MemoryRow";
import { inp, panel } from "./memoryUi";

const UNDO_MS = 7_000;

export interface MemoryListHandle {
  /** Bring one memory into view, with its old wording if it was changed. */
  open: (id: string) => void;
}

/** A row that was just muted, forgotten or brought back stays where it was, as a line with Undo. */
interface Moved {
  /** The row as it was, which is also where it is shown. */
  was: CompanionMoment;
  inMind: boolean;
}

/**
 * Everything a chat bot remembers about the person: edit, mute, forget and
 * restore. Mount it with `key={botId}`. Each row's unsaved wording and open
 * parts are kept here by id, since a live update can move a row between groups.
 */
export default function MemoryList({ botId, botName, canSave, data, now, show, ref }: {
  botId: string;
  botName: string;
  /** Whether the bot has the tools to save a memory when asked. */
  canSave: boolean;
  data: CompanionMemoryData;
  now: number;
  show: ReturnType<typeof useCompanionMemory>["show"];
  ref?: Ref<MemoryListHandle>;
}) {
  const [tab, setTab] = useState<MemoryTab>("active");
  const [search, setSearch] = useState("");
  const [rows, setRows] = useState<Record<string, RowState>>({});
  const [moved, setMoved] = useState<Record<string, Moved>>({});
  const [hit, setHit] = useState<{ id: string } | null>(null);
  const section = useRef<HTMLElement>(null);

  const { memories, status } = data;
  const latest = updateGroups(status.updates)[0];
  const patch = (id: string, change: RowState) => setRows((old) => ({ ...old, [id]: { ...old[id], ...change } }));
  const settle = (id: string, mine?: Moved) => setMoved((old) => {
    if (!old[id] || (mine && old[id] !== mine)) return old;
    const rest = { ...old };
    delete rest[id];
    return rest;
  });

  useImperativeHandle(ref, () => ({
    open: (id) => {
      const memory = memories.find((m) => m.id === id);
      if (!memory) return;
      settle(id);
      setTab(memory.status);
      setSearch("");
      if (latest?.changes.some((c) => c.id === id && c.kind === "Changed") && memory.old_versions.length) patch(id, { open: "old" });
      setHit({ id });
    },
  }));
  useEffect(() => {
    if (!hit) return;
    const row = section.current?.querySelector<HTMLElement>(`[data-memory="${CSS.escape(hit.id)}"]`);
    row?.scrollIntoView({ block: "center", behavior: "smooth" });
    row?.focus({ preventScroll: true });
  }, [hit]);

  /** Run one change of one memory; only its own row waits, and only its own unsaved wording is let go. */
  const change = async (memory: CompanionMoment, make: () => Promise<CompanionMoment | null>, done: RowState = {}): Promise<boolean> => {
    patch(memory.id, { busy: true, error: undefined });
    try {
      const saved = await make();
      show(saved ? { memories: [saved] } : { deleted: [memory.id] });
      patch(memory.id, { ask: false, ...done, busy: false });
      return true;
    } catch (e) {
      patch(memory.id, { busy: false, error: e instanceof Error ? e.message : "That didn't work." });
      return false;
    }
  };

  const move = async (memory: CompanionMoment, make: () => Promise<CompanionMoment>) => {
    if (!await change(memory, make, { open: undefined, draft: undefined })) return;
    const mine: Moved = { was: memory, inMind: status.in_mind.includes(memory.id) };
    setMoved((old) => ({ ...old, [memory.id]: mine }));
    setTimeout(() => settle(memory.id, mine), UNDO_MS);
  };

  /** Back to how it was before the move. */
  const undo = async (current: CompanionMoment, { was }: Moved) => {
    const back = was.status === "retired" ? () => toolsApi.forgetCompanionMoment(botId, was.id)
      : current.status === "retired" ? () => toolsApi.restoreCompanionMoment(botId, was.id, was.status === "muted")
        : () => toolsApi.updateCompanionMoment(botId, was.id, { status: was.status as "active" | "muted" });
    if (await change(current, back, { focus: was.status === "retired" ? "restore" : "edit" })) settle(was.id);
  };

  const act = (memory: CompanionMoment, action: RowAction) => {
    const { id } = memory;
    const row = rows[id] ?? {};
    switch (action) {
      case "edit": return patch(id, { draft: { text: memory.what, from: memory.what, tab, inMind: inMind(memory) }, ask: false, error: undefined });
      case "cancel": return patch(id, { draft: undefined, error: undefined, focus: "edit" });
      case "save": {
        const text = row.draft?.text.trim() ?? "";
        if (text && memory.status === "retired") return void change(memory, async () => {
          const back = await toolsApi.restoreCompanionMoment(botId, id, row.draft?.tab === "muted");
          return text === row.draft?.from ? back : toolsApi.updateCompanionMoment(botId, id, { what: text });
        }, { draft: undefined, focus: "edit" });
        // Nothing typed: saving would put back wording changed elsewhere since.
        if (!text || text === row.draft?.from) return patch(id, { draft: undefined, focus: "edit" });
        return void change(memory, () => toolsApi.updateCompanionMoment(botId, id, { what: text }), { draft: undefined, focus: "edit" });
      }
      case "messages": case "old": return patch(id, { open: row.open === action ? undefined : action });
      case "revert": return void change(memory, () => toolsApi.revertCompanionMoment(botId, id), { open: undefined, focus: "edit" });
      case "mute": return void move(memory, () => toolsApi.updateCompanionMoment(botId, id, { status: "muted" }));
      case "unmute": return void move(memory, () => toolsApi.updateCompanionMoment(botId, id, { status: "active" }));
      case "forget": return void move(memory, () => toolsApi.forgetCompanionMoment(botId, id));
      case "restore": return void move(memory, () => toolsApi.restoreCompanionMoment(botId, id));
      case "ask": return patch(id, { ask: true, focus: "keep" });
      case "keep": return patch(id, { ask: false, focus: "ask" });
      case "delete": return void change(memory, async () => {
        await toolsApi.deleteCompanionMomentForever(botId, id);
        return null;
      });
      case "undo": return moved[id] ? void undo(memory, moved[id]) : undefined;
    }
  };

  const needle = search.trim();
  const byId = new Map(memories.map((m) => [m.id, m]));
  // A moved row keeps its old place on the tab it left, for as long as it can be undone. Its new tab already lists it.
  const movedHere = (m: CompanionMoment) => (moved[m.id]?.was.status === tab ? moved[m.id] : undefined);
  // One being edited also stays put, even if an update forgets it meanwhile.
  const draftHere = (m: CompanionMoment) => (rows[m.id]?.draft?.tab === tab ? rows[m.id].draft : undefined);
  const placed = memories.map((m) => movedHere(m)?.was ?? (draftHere(m) ? { ...m, status: tab } : m));
  const shown = inTab(placed, tab).filter((m) => m.what.toLowerCase().includes(needle.toLowerCase()));
  const count = (which: MemoryTab) => memories.filter((m) => m.status === which).length;
  const inMind = (m: CompanionMoment) => movedHere(m)?.inMind ?? draftHere(m)?.inMind ?? status.in_mind.includes(m.id);

  const list = (items: CompanionMoment[]) => (
    <ul className="mt-1.5 flex flex-col gap-1.5">
      {items.map((m) => (
        <MemoryRow
          key={m.id} memory={byId.get(m.id)!} botId={botId} botName={botName} now={now} query={needle}
          state={{ ...rows[m.id], draft: draftHere(m) }} movedFrom={movedHere(m)?.was.status} tag={recentTag(m, latest, now)} hit={hit?.id === m.id}
          onType={(text) => patch(m.id, { draft: { ...draftHere(m)!, text } })}
          onAct={(action) => act(byId.get(m.id)!, action)}
        />
      ))}
    </ul>
  );
  const intro = tab === "muted" ? `${botName} still knows these but never brings them up.`
    : tab === "retired" ? `${botName} no longer uses these. Restore any of them, or delete it for good. Your chat history isn’t touched.` : "";
  const groups = [
    { title: "Always in mind", note: `In every chat with ${botName}`, items: shown.filter(inMind) },
    { title: "Looked up when needed", note: `${botName} searches these when they fit`, items: shown.filter((m) => !inMind(m)) },
  ];

  return (
    <section ref={section} aria-labelledby="memory-list" className={panel}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h2 id="memory-list" className="text-body font-semibold text-white">What {botName} remembers</h2>
        <div className="flex w-full min-w-0 flex-col gap-2 @xl:w-auto @xl:flex-row @xl:items-center">
          <div className="@xl:w-auto">
            <SegmentedControl
              fill label="Which memories" value={tab} onChange={(next) => { setTab(next); setHit(null); }}
              items={[
                { key: "active", label: "Remembered", count: count("active") },
                { key: "muted", label: "Muted", count: count("muted") },
                { key: "retired", label: "Forgotten", count: count("retired") },
              ]}
            />
          </div>
          <label className="relative @xl:w-[210px]">
            <span className="sr-only">Find a memory</span>
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-white/45" aria-hidden />
            <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Find a memory…"
              className={`${inp} min-h-10 !pl-[30px] @xl:min-h-0`} />
          </label>
        </div>
      </div>

      {shown.length ? (
        <>
          {intro ? <p className="mt-2.5 px-0.5 text-caption text-white/60">{intro}</p> : null}
          {tab === "active" ? groups.filter((g) => g.items.length).map((g) => (
            <div key={g.title}>
              <div className="mt-3.5 flex flex-wrap items-baseline gap-x-2.5 px-0.5">
                <h3 className="text-label font-semibold text-white/85">{g.title}</h3>
                {status.on ? <p className="text-caption text-white/50">{g.note}</p> : null}
              </div>
              {list(g.items)}
            </div>
          )) : list(shown)}
        </>
      ) : (
        <p className="mx-auto max-w-[56ch] px-2 py-5 text-center text-label text-white/60">
          {needle ? `No memories match “${needle}”.`
            : tab === "muted" ? "Nothing muted."
              : tab === "retired" ? "Nothing forgotten."
                : count("muted") + count("retired") ? "Nothing here right now."
                  : !status.on || !status.can_update ? "No memories yet."
                    : `No memories yet. They show up here after the first nightly update.${canSave ? ` To save something right away, tell ${botName} to remember it.` : ""}`}
        </p>
      )}
    </section>
  );
}
