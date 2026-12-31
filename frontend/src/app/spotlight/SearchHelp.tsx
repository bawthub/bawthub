import { useEffect, useRef, type ReactNode } from "react";
import { Info } from "lucide-react";
import { CONTROL } from "./SearchField";

/** "closed", opened by mouse hover (closes on leave), or pinned by click/tap/key. */
export type HelpState = "closed" | "hover" | "pinned";

interface Props {
  state: HelpState;
  onState: (state: HelpState) => void;
  /** Insert a message-filter token into the query (replaces that key's token). */
  onInsert: (key: "from" | "in", value: string) => void;
  /** A real, searchable bot slug for examples; omitted when there is none. */
  exampleBot?: string;
  /** Platform shortcut label, e.g. "⌘K" or "Ctrl+K". */
  shortcut: string;
}

const HOVER_CLOSE_MS = 150;
const TOKEN = "rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-label text-sky-100";
const INSERT = "min-h-8 rounded px-1.5 pointer-coarse:min-h-11 pointer-coarse:min-w-11 font-mono text-label text-sky-200 underline decoration-sky-300/40 underline-offset-2 hover:bg-white/[0.07] hover:text-white focus-visible:outline-2 focus-visible:outline-sky-300";

/** Spotlight (i) help: documents the query syntax that lives in messageQuery.ts
 *  and what each provider actually matches. Esc is handled by Spotlight's own
 *  key handler so it closes this before closing the search (TASK-1376). */
export default function SearchHelp({ state, onState, onInsert, exampleBot, shortcut }: Props) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const open = state !== "closed";
  const clearTimer = () => { window.clearTimeout(timer.current); timer.current = undefined; };
  useEffect(() => clearTimer, []);

  useEffect(() => {
    if (state !== "pinned") return;
    const onPointerDown = (event: PointerEvent) => {
      if (!wrapperRef.current?.contains(event.target as Node)) onState("closed");
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [state, onState]);

  const insert = (key: "from" | "in", value: string) => <button type="button" className={INSERT}
    onClick={() => onInsert(key, value)} aria-label={`Insert ${key}:${value} into search`}>{key}:{value}</button>;
  const row = (syntax: ReactNode, meaning: ReactNode) => <tr className="align-top">
    <th scope="row" className="whitespace-nowrap py-0.5 pr-3 text-left font-normal">{syntax}</th>
    <td className="py-0.5 text-white/75">{meaning}</td>
  </tr>;
  const code = (text: string) => <code className={TOKEN}>{text}</code>;

  return <div ref={wrapperRef} className="contents"
    onPointerEnter={(event) => { if (event.pointerType !== "mouse") return; clearTimer(); if (state === "closed") onState("hover"); }}
    onPointerLeave={(event) => {
      if (event.pointerType !== "mouse" || state !== "hover") return;
      clearTimer(); timer.current = window.setTimeout(() => onState("closed"), HOVER_CLOSE_MS);
    }}>
    <button type="button" aria-label="Search help" aria-expanded={open} aria-controls="spotlight-search-help"
      className={`${CONTROL} !px-3 ${open ? "bg-white/[0.07] text-white" : ""}`}
      // Pointer pinning keeps focus in the input so ↑/↓/Enter still drive results;
      // keyboard users who Tab here keep focus on the button as usual.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => { clearTimer(); onState(state === "pinned" ? "closed" : "pinned"); }}>
      <Info className="h-5 w-5" aria-hidden />
    </button>
    {open && <div id="spotlight-search-help" role="dialog" aria-label="Search help"
      className="absolute inset-x-2 top-12 z-30 max-h-[calc(100%-3.5rem)] overflow-y-auto overscroll-contain rounded-xl border border-white/10 bg-slate-900/[0.97] p-3 text-body text-white/85 shadow-2xl shadow-black/40 sm:left-auto sm:right-3 sm:w-[30rem]">
      <h2 className="mb-1 text-caption font-semibold uppercase tracking-wide text-white/60">What it searches</h2>
      <table className="mb-3 w-full text-label"><tbody>
        {row("Locations", "Page and menu names, descriptions and keywords")}
        {row("Sessions", "Your conversation titles, bot names, model/provider labels")}
        {row("Tasks", <>Title, description, label or ID, e.g. {code("TASK-123")}</>)}
        {row("Projects", "Project name and description")}
        {row("Messages", <>Phrases from searchable bots&apos; conversations (bots hidden from global search are left out). Filters → <b className="font-medium text-white/85">Exact</b> matches the literal text (IDs, paths); <b className="font-medium text-white/85">Words</b> matches related word forms.</>)}
      </tbody></table>

      <h2 className="mb-1 text-caption font-semibold uppercase tracking-wide text-white/60">Task labels</h2>
      <table className="mb-3 w-full text-label"><tbody>
        {row(code("label:<name>"), "Tasks with that label. Labels in use are offered as you type.")}
        {row(code('label:"two words"'), "A label with a space. Add words to narrow further.")}
      </tbody></table>

      <h2 className="mb-1 text-caption font-semibold uppercase tracking-wide text-white/60">Message filters</h2>
      <table className="w-full text-label"><tbody>
        {row(insert("from", "me"), "Messages you sent (the selected user)")}
        {row(<>{code("from:<bot>")}{exampleBot && <> {insert("from", exampleBot)}</>}</>, "Messages a bot wrote. A known bot name wins.")}
        {row(code("from:<user>"), "Messages from that user (any name that isn't a bot)")}
        {row(<span className="flex flex-col gap-1">{code("from:bot:<name>")}{code("from:user:<id>")}</span>, "Explicit author type, no guessing")}
        {row(<>{code("in:<bot>")}{exampleBot && <> {insert("in", exampleBot)}</>}</>, "Only that bot's conversations")}
      </tbody></table>
      <ul className="mt-2 list-disc space-y-0.5 pl-5 text-label text-white/70">
        <li>Combine with words: {code("from:me deploy")}</li>
        <li>Repeat a filter and the last one wins; {code("from:")} with no value is ignored.</li>
        <li>Filters search Messages only; other sources pause while one is set.</li>
        <li>The From / In controls under Filters write these same tokens.</li>
      </ul>

      <h2 className="mb-1 mt-3 text-caption font-semibold uppercase tracking-wide text-white/60">Keys</h2>
      <table className="w-full text-label"><tbody>
        {row(code(shortcut), "Open or close search")}
        {row(code("↑ / ↓"), "Move through results")}
        {row(code("→ / ←"), "Expand or collapse the selected message (cursor at the end of the query)")}
        {row(code("Enter"), "Open the selected result")}
        {row(code("Esc"), "Close this help or Filters first, then search")}
      </tbody></table>
    </div>}
  </div>;
}
