import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { ChevronDown } from "lucide-react";
import type { AgentTask } from "@/app/tasks/api";
import { fitTabs } from "@/lib/tabOverflow";
import AnchoredPopover from "@/lib/ui/AnchoredPopover";
import { taskHistoryStartsCollapsed } from "./taskHistoryVisibility";

const brief: Record<string, string> = {
  "What changed": "Changes", "Cost & process retro": "Retro", "Change history": "History",
  "Agent response": "Response", "Changed files": "Files",
};

export function sectionOrder(closed: boolean) {
  const checks = ["checks", "Attachments"];
  return ["Top", ...(closed ? ["What changed", "Conversations", ...checks] : [...checks, "What changed"]),
    "Description", "Design spec", "Steps", "Dependencies", "Review", "Review history", "Cost & process retro",
    "Change history", "Agent response", ...closed ? [] : ["Conversations"], "Changed files"];
}

// Only the section itself knows whether it has content, especially for asynchronously
// loaded reviews, files and conversations. No second subscription or text matching.
export function destinations(body: HTMLElement) {
  const found = new Map<string, HTMLElement>();
  for (const section of body.querySelectorAll<HTMLElement>("[data-task-jump]")) {
    found.set(section.dataset.taskJump!, section);
  }
  return found;
}

export function reveal(section: HTMLElement) {
  const toggles = Array.from(section.querySelectorAll<HTMLButtonElement>("button[data-jump-open]"));
  // Leave the reader's choice of image group alone unless all groups are folded.
  if (toggles.every(button => button.getAttribute("aria-expanded") === "false")) toggles[0]?.click();
  section.querySelector<HTMLButtonElement>("button[data-jump-more]")?.click();
}

const tabStyle = "relative inline-flex min-w-11 shrink-0 items-center justify-center gap-1 whitespace-nowrap px-2 sm:px-2.5";
const focus = "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sky-300 enabled:hover:bg-sky-200/10 disabled:text-slate-400 disabled:font-normal disabled:cursor-default";

export default function TaskQuickNav({ task, body }: { task: AgentTask; body: RefObject<HTMLDivElement | null> }) {
  const closed = taskHistoryStartsCollapsed(task);
  const keys = sectionOrder(closed);
  const [targets, setTargets] = useState(new Map<string, HTMLElement>());
  const [active, setActive] = useState("Top");
  const [visible, setVisible] = useState([0]);
  const [open, setOpen] = useState(false);
  const nav = useRef<HTMLElement>(null);
  const ruler = useRef<HTMLDivElement>(null);
  const all = useRef<HTMLButtonElement>(null);
  const selected = useRef<{ key: string; offset: number } | null>(null);
  const current = active === "Top" || targets.has(active) ? active : "Top";
  const check = !closed && task.status === "NEEDS_USER" ? "Needs you" : !closed && task.status === "REVIEW" ? "What to check" : "Where to look";
  const items = keys.map(key => ({ key, label: key === "checks" ? check : key,
    disabled: key !== "Top" && !targets.has(key),
    count: key === "Steps" ? task.steps?.length : targets.get(key)?.dataset.jumpCount,
  }));

  useEffect(() => {
    const area = body.current!;
    area.scrollTo({ top: 0 });
    let sections = destinations(area);
    queueMicrotask(() => setTargets(sections));
    function track() {
      // Near the end several sections can share the same scroll offset.
      if (selected.current && Math.abs(area.scrollTop - selected.current.offset) < 1 && sections.has(selected.current.key)) return;
      selected.current = null;
      let at = "Top";
      const edge = area.getBoundingClientRect().top + 20;
      if (area.scrollTop > 0) {
        const bottom = area.scrollTop + area.clientHeight >= area.scrollHeight - 1;
        for (const [key, node] of sections) {
          if (!bottom && node.getBoundingClientRect().top > edge) break;
          at = key;
        }
      }
      setActive(at);
    }
    const observer = new window.MutationObserver(records => {
      const next = destinations(area);
      if (!records.some(record => record.attributeName === "data-jump-count") &&
          next.size === sections.size && [...next].every(([key, el]) => sections.get(key) === el)) return;
      sections = next;
      setTargets(next);
      track();
    });
    observer.observe(area, { childList: true, subtree: true, attributeFilter: ["data-task-jump", "data-jump-count"] });
    area.addEventListener("scroll", track, { passive: true });
    return () => { observer.disconnect(); area.removeEventListener("scroll", track); };
  }, [body]);

  useLayoutEffect(() => {
    const bar = nav.current!;
    const row = ruler.current!;
    const measure = () => {
      const widths = Array.from(row.children, el => el.getBoundingClientRect().width);
      const moreWidth = widths.pop()!;
      const fit = fitTabs({ widths, active: sectionOrder(closed).indexOf(current), moreWidth, available: bar.clientWidth, gap: 0 });
      setVisible(old => old.join() === fit.visible.join() ? old : fit.visible);
      if (!fit.overflow.length) setOpen(false);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    observer.observe(row);
    return () => observer.disconnect();
  }, [current, closed, targets, check]);

  function jump(key: string) {
    setOpen(false);
    const area = body.current!;
    const node = targets.get(key);
    if (!node && key !== "Top") return;
    if (node) reveal(node);
    area.scrollTo({ top: node ? area.scrollTop + node.getBoundingClientRect().top - area.getBoundingClientRect().top - 12 : 0 });
    selected.current = { key, offset: area.scrollTop };
    setActive(key);
    if (open) all.current?.focus({ preventScroll: true });
  }

  const more = <>All <ChevronDown size={13} aria-hidden /></>;
  const labelFor = ({ label, count }: typeof items[number]) => <>{brief[label] ?? label}{!!count && <span className="text-caption opacity-80">{count}</span>}</>;
  return <nav ref={nav} aria-label="Task sections" className="relative flex min-w-0 flex-1 overflow-hidden text-caption font-medium text-sky-100">
    <div ref={ruler} aria-hidden className="invisible absolute flex w-max">
      {items.map(item => <span className={tabStyle} key={item.key}>{labelFor(item)}</span>)}
      <span className={tabStyle}>{more}</span>
    </div>
    {items.map((item, i) => visible.includes(i) && <button key={item.key} type="button" title={item.label}
      disabled={item.disabled} aria-current={current === item.key ? "location" : undefined} onClick={() => jump(item.key)}
      className={`${tabStyle} ${focus} ${current === item.key ? "bg-sky-300/10 text-sky-200 shadow-[inset_0_-2px_#7dd3fc]" : ""}`}>
      {i > 0 && <span aria-hidden className="absolute inset-y-1/4 left-0 w-px bg-sky-200/20" />}{labelFor(item)}
    </button>)}
    {visible.length < items.length && <button type="button" ref={all} className={`${tabStyle} ${focus} ml-auto bg-white/5`}
      aria-expanded={open} aria-label="All sections" onClick={() => setOpen(value => !value)}>{more}</button>}
    <AnchoredPopover open={open} onClose={() => setOpen(false)} anchorRef={all} align="right">
      <div className="floating-glass-surface !bg-slate-950 w-[min(16rem,calc(100vw-16px))] rounded-xl border p-1 text-label text-white/90">
        {items.map(item => <button type="button" key={item.key} disabled={item.disabled}
          aria-current={current === item.key ? "location" : undefined} onClick={() => jump(item.key)}
          className={`${focus} flex min-h-11 w-full items-center justify-between rounded-lg px-3 text-left aria-[current=location]:text-sky-300`}>
          {item.label}<span className="text-caption">{item.disabled ? "Empty" : item.count}</span>
        </button>)}
      </div>
    </AnchoredPopover>
  </nav>;
}
