import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { ChevronDown } from "lucide-react";
import type { AgentTask } from "@/app/tasks/api";
import { fitTabs } from "@/lib/tabOverflow";
import AnchoredPopover from "@/lib/ui/AnchoredPopover";
import { JumpDivider, jumpFocus, jumpSelected, jumpTab } from "@/lib/ui/JumpBar";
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
  // The task detail chunk can mount later than this bar. Wait for the first scan too.
  const [pending, setPending] = useState(new Set(["*"]));
  const items = keys.map(key => ({ key, label: key === "checks" ? check : key,
    disabled: key !== "Top" && !targets.has(key),
    count: key === "Steps" ? task.steps?.length : targets.get(key)?.dataset.jumpCount,
  }));
  const tabs = items.filter(item => !item.disabled);
  const inactive = items.filter(item => item.disabled);
  const reserveAll = inactive.length > 0;
  const activeIndex = tabs.findIndex(item => item.key === current);

  useEffect(() => {
    const area = body.current!;
    area.scrollTo({ top: 0 });
    let sections = destinations(area);
    let loading: string | undefined;
    function trackLoading() {
      const keys = Array.from(area.querySelectorAll<HTMLElement>("[data-jump-pending]"), node => node.dataset.jumpPending!);
      if (keys.join() !== loading) {
        loading = keys.join();
        setPending(new Set(keys));
      }
    }
    queueMicrotask(() => { setTargets(sections); trackLoading(); });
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
      trackLoading();
      const next = destinations(area);
      if (!records.some(record => record.attributeName === "data-jump-count") &&
          next.size === sections.size && [...next].every(([key, el]) => sections.get(key) === el)) return;
      sections = next;
      setTargets(next);
      track();
    });
    observer.observe(area, { childList: true, subtree: true, attributeFilter: ["data-task-jump", "data-jump-count", "data-jump-pending"] });
    area.addEventListener("scroll", track, { passive: true });
    return () => { observer.disconnect(); area.removeEventListener("scroll", track); };
  }, [body]);

  useLayoutEffect(() => {
    const bar = nav.current!;
    const row = ruler.current!;
    const measure = () => {
      const widths = Array.from(row.children, el => el.getBoundingClientRect().width);
      const moreWidth = widths.pop()!;
      // Even if every populated tab fits, All still lists the empty sections.
      const fit = fitTabs({ widths, active: activeIndex, moreWidth: reserveAll ? 0 : moreWidth,
        available: bar.clientWidth - (reserveAll ? moreWidth : 0), gap: 0 });
      setVisible(old => old.join() === fit.visible.join() ? old : fit.visible);
      if (!reserveAll && !fit.overflow.length) setOpen(false);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    observer.observe(row);
    return () => observer.disconnect();
  }, [activeIndex, reserveAll, closed, targets, check]);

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
      {tabs.map(item => <span className={jumpTab} key={item.key}>{labelFor(item)}</span>)}
      <span className={jumpTab}>{more}</span>
    </div>
    {tabs.map((item, i) => visible.includes(i) && <button key={item.key} type="button" title={item.label}
      disabled={item.disabled} aria-current={current === item.key ? "location" : undefined} onClick={() => jump(item.key)}
      className={`${jumpTab} ${jumpFocus} ${current === item.key ? jumpSelected : ""}`}>
      {i > 0 && <JumpDivider />}{labelFor(item)}
    </button>)}
    {visible.length < items.length && <button type="button" ref={all} className={`${jumpTab} ${jumpFocus} ml-auto bg-white/5`}
      disabled={pending.has("*")} aria-expanded={open} aria-label="All sections" onClick={() => setOpen(value => !value)}>{more}</button>}
    <AnchoredPopover open={open} onClose={() => setOpen(false)} anchorRef={all} align="right">
      <div className="floating-glass-surface !bg-slate-950 w-[min(16rem,calc(100vw-16px))] rounded-xl border p-1 text-label text-white/90">
        {[...tabs, ...inactive.filter(item => pending.has(item.key)), ...inactive.filter(item => !pending.has(item.key))].map(item => <button type="button" key={item.key} disabled={item.disabled}
          aria-current={current === item.key ? "location" : undefined} onClick={() => jump(item.key)}
          className={`${jumpFocus} flex min-h-11 w-full items-center justify-between rounded-lg px-3 text-left aria-[current=location]:text-sky-300`}>
          {item.label}<span className="text-caption">{!item.disabled ? item.count : pending.has(item.key) ? "Loading…" : "Empty"}</span>
        </button>)}
      </div>
    </AnchoredPopover>
  </nav>;
}
