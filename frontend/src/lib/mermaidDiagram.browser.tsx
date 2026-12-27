// TASK-4343 regression: a diagram's labels show in full whatever font the message
// around it uses, and Reset goes back to where the full-screen diagram opened.
// Run: node scripts/browser-checks/run.mjs mermaid-diagram
import { createRoot } from "react-dom/client";
import MermaidDiagram from "@/lib/MermaidDiagram";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const TALL = `flowchart TD\n${Array.from({ length: 39 }, (_, i) => `  N${i + 1}[Node ${i + 1}] --> N${i + 2}[Node ${i + 2}]`).join("\n")}`;
const KINDS: Record<string, string> = {
  flowchart: TALL,
  "labelled arrows": "flowchart LR\n  A[Check the queue] -->|nothing waiting| B{Is it running?}\n  B -->|yes| C([Finished])",
  state: "stateDiagram-v2\n  [*] --> Waiting\n  Waiting --> Running: picked up\n  Running --> [*]",
  sequence: "sequenceDiagram\n  participant Walker\n  Walker->>Courier: Is the parcel ready to go?\n  Note over Courier: Checks the shelf\n  Courier-->>Walker: Not yet",
  pie: "pie title Where the time goes\n  \"Waiting for a reply\" : 60\n  \"Writing\" : 40",
  class: "classDiagram\n  class Delivery {\n    +String recipient\n    +send() bool\n  }",
};

/** The fonts its words are drawn in. */
const fonts = (el: Element) => [...new Set([...el.querySelectorAll("text, foreignObject *")]
  .filter((part) => part.textContent?.trim()).map((part) => getComputedStyle(part).fontFamily))].join(" / ");
/** Labels whose text is wider than the box the diagram gave them. */
const cut = (el: Element) => [...el.querySelectorAll("foreignObject")].filter((box) => {
  const text = box.firstElementChild;
  return !!text?.textContent?.trim() && text.getBoundingClientRect().width > box.getBoundingClientRect().width + 0.5;
}).length;

export async function verifyMermaidDiagram() {
  const checks: Record<string, boolean> = {};
  const host = document.body.appendChild(document.createElement("div"));
  host.style.cssText = "position:fixed;inset:0;overflow:auto;z-index:1";
  const root = createRoot(host);
  const show = async (className: string, code: string) => {
    root.render(null); // so the last diagram isn't taken for this one
    await wait(50);
    root.render(<div className={className}><MermaidDiagram code={code} /></div>);
    for (let i = 0; i < 100 && !host.querySelector(".mermaid-diagram svg"); i++) await wait(100);
    return host.querySelector(".mermaid-diagram svg")!;
  };
  try {
    for (const [kind, code] of Object.entries(KINDS)) {
      const plainSvg = await show("", code);
      const plain = plainSvg.getBoundingClientRect();
      const plainFonts = fonts(plainSvg);
      const svg = await show("quick-chat-message", code);
      const box = svg.getBoundingClientRect();
      checks[`${kind}: the same font in either place`] = plainFonts !== "" && fonts(svg) === plainFonts;
      checks[`${kind}: no label is cut in Quick reply's font`] = cut(svg) === 0;
      checks[`${kind}: the same size in either font`] = Math.abs(box.width - plain.width) < 1 && Math.abs(box.height - plain.height) < 1;
    }

    await show("quick-chat-message", TALL);
    host.querySelector<HTMLElement>('[aria-label="View diagram fullscreen"]')!.click();
    await wait(200);
    const viewer = document.querySelector('[aria-label="Diagram viewer"]')!;
    const scroller = viewer.querySelector<HTMLElement>(".overflow-auto")!;
    const press = async (label: string) => { viewer.querySelector<HTMLElement>(`[aria-label="${label}"]`)!.click(); await wait(100); };
    const at = () => [scroller.scrollLeft, scroller.scrollTop, viewer.querySelector("svg")!.getBoundingClientRect().height].join();
    const opened = at();
    checks["full screen: no label is cut"] = cut(viewer) === 0;
    checks["full screen: the diagram is taller than the screen"] = scroller.scrollHeight > scroller.clientHeight;
    await press("Zoom in");
    checks["zooming moves it"] = at() !== opened;
    await press("Reset zoom");
    checks["Reset goes back to where it opened"] = at() === opened;
    scroller.scrollTop = 300;
    await press("Reset zoom");
    checks["Reset goes back after only scrolling"] = at() === opened;
    await press("Close diagram viewer");
  } finally {
    root.unmount();
    host.remove();
  }
  return { ok: Object.values(checks).every(Boolean), checks };
}
