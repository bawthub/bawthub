// TASK-5027 regression: with a finger, both ends of a web page in the Playground
// viewer can be reached, and the viewer's bars never lie over its top for good.
//  - A mockup in `<bh-page>` frames whose own CSS stops its page from scrolling.
//  - A page of panels, which can't scroll as a whole and jumps to its end when resized.
// At a phone's width and an unfolded foldable's.
// And two fingers zoom it, in and out, until all of it is in view, without laying it out again.
// Run: node scripts/browser-checks/run.mjs playground-scroll-out playground-pinch-zoom
import { STORAGE_SAVE } from "./api";

type Point = [x: number, y: number];
const tools = window as unknown as { __finger: (points: Point[]) => Promise<void>; __pinch: (middle: Point, apart: number, to: number) => Promise<void>; __tap: (x: number, y: number) => Promise<void>; __shot: (label: string) => Promise<void> };
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const PANELS = `<style>html,body,#app{margin:0;height:100%;overflow:hidden}#app{display:flex;flex-direction:column;background:#0b1730;color:#fff;font:16px sans-serif}
#top,#bottom{flex:none;padding:16px;background:#1e3a5f}#list{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain}#list p{margin:0;padding:16px}</style>`;
const BODY = `<div id="app"><div id="top">Top controls</div><div id="list">${Array.from({ length: 40 }, (_, i) => `<p>Row ${i + 1}</p>`).join("")}</div><div id="bottom">Bottom controls</div></div>
<script>(function(){var list=document.getElementById("list");function end(){list.scrollTop=list.scrollHeight}addEventListener("resize",end);addEventListener("load",end)})()</script>`;
/** Tells the check where the page's own scroll and its panel's stand; the sandbox keeps the check from looking. */
const PROBE = `<script>requestAnimationFrame(function tell(){requestAnimationFrame(tell);var page=document.scrollingElement,list=document.getElementById("list");
var of=function(el){return el&&{top:el.scrollTop,max:el.scrollHeight-el.clientHeight}};top.postMessage({probe:!!document.querySelector(".bh-page")||parent===top,page:of(page),list:of(list),
box:(function(b){return[b.left,b.top,b.right,b.bottom]})(document.body.getBoundingClientRect()),width:innerWidth,height:innerHeight,laid:[document.body.offsetWidth,document.body.offsetHeight].concat([].map.call(document.body.querySelectorAll("*"),function(e){return e.offsetWidth})).join(),
styles:document.documentElement.style.cssText+"|"+document.body.style.cssText,taps:document.body.dataset.taps,button:(function(e){if(!e)return null;var b=e.getBoundingClientRect();return[b.left+b.width/2,b.top+b.height/2]})(document.getElementById("tap"))},"*")})</script>`;
const page = (body: string) => `<!doctype html><html><head><meta name="bawthub-styles" content="app">${PANELS}</head><body>${body}${PROBE}</body></html>`;
const SCENES = {
  framed: page(`<bh-page note="A sample mockup.">${BODY}</bh-page>`),
  panels: page(BODY),
};
/** A desktop page wider than either window, with a bar that sticks to it. */
const WIDE = `<!doctype html><html><head><style>body{margin:0;width:1440px;font:16px sans-serif}#bar{position:sticky;top:0;padding:16px;background:#1e3a5f;color:#fff}
.row{display:grid;grid-template-columns:repeat(4,1fr);gap:16px;padding:16px}.row div{height:200px;background:#cbd5e1}</style></head><body><div id="bar">A desktop page</div>
${'<div class="row"><div>1</div><div>2</div><div>3</div><div>4</div></div>'.repeat(5)}<button id="tap" style="margin:16px;padding:16px" onclick="document.body.dataset.taps=+(document.body.dataset.taps||0)+1">Tap</button>${PROBE}</body></html>`;

type Reach = { top: number; max: number };
type Seen = { page: Reach; list: Reach | null; box: [left: number, top: number, right: number, bottom: number]; width: number; height: number;
  laid: string; styles: string; taps?: string; button: Point | null };

async function until(ready: () => unknown, ms = 15_000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(50)) if (ready()) return true;
  return false;
}

async function swipe(x: number, from: number, by: number) {
  await tools.__finger(Array.from({ length: 13 }, (_, i): Point => [x, from + (by * i) / 12]));
  await wait(700);
}

const frame = () => document.querySelector<HTMLIFrameElement>("[data-testid='playground-viewer'] iframe");
const bars = () => document.querySelector("[data-testid='playground-bars']")!.getBoundingClientRect();

/** Opens each page in the viewer from a chat and runs `check` on it. */
async function eachPage(pages: Record<string, string>, check: (name: string, now: () => Seen, checks: Record<string, boolean>) => Promise<void>) {
  const checks: Record<string, boolean> = {};
  let seen: Seen | null = null;
  const listen = ({ data }: MessageEvent) => { if (data?.probe) seen = data; };
  window.addEventListener("message", listen);
  const real = window.fetch;
  let html = "";
  window.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    const id = /pg_[0-9A-Z]{26}/.exec(url)?.[0];
    if (url.includes("/sample-page")) return new Response(html);
    if (!id) return real(input, init);
    const artifact = { id, title: "A sample page", note: "What it is for.", sender_bot_id: "alpha", kind: "html", status: "opened", revision: 1,
      size_bytes: html.length, created_at: "2026-11-11T00:00:00Z", updated_at: "2026-11-11T00:00:00Z" };
    if (url.includes("/saved")) return Response.json({ version: 0, data: {} });
    return Response.json(url.includes("/open") ? { artifact, content_path: `/sample-page/${id}` } : artifact);
  };
  const go = (to: string) => { window.history.pushState({}, "", to); window.dispatchEvent(new PopStateEvent("popstate")); };
  try {
    for (const [index, [name, source]] of Object.entries(pages).entries()) {
      html = source;
      seen = null;
      go(`/chat/alpha?pgItem=pg_01JABCDEFGHJKMNPQRSTVWXYZ${index}`);
      checks[`${name}: opens`] = await until(() => seen && frame());
      await wait(800);
      await check(name, () => seen!, checks);
      go("/chat/alpha");
      await until(() => !frame());
    }
  } finally {
    window.fetch = real;
    window.removeEventListener("message", listen);
  }
  return { ok: Object.values(checks).every(Boolean), checks };
}

export const verifyScrollOut = () => eachPage(SCENES, async (name, now, checks) => {
  const middle = window.innerHeight / 2;
  // On a phone a finger always lands inside the mockup's screen.
  for (let i = 0; i < 12; i++) await swipe(190, middle + 150, -300);
  await tools.__shot(`${name}-end`);
  if (name === "framed") {
    checks["framed: the page around the screens scrolls"] = now().page.max > 100;
    checks["framed: its end can be reached"] = now().page.max - now().page.top < 2;
  } else {
    checks["panels: the bars stay clear of the page's top after scrolling down"] = bars().bottom <= frame()!.getBoundingClientRect().top + 1;
    await swipe(190, middle - 50, 100);
    const { top } = now().list!;
    checks["panels: a swipe back scrolls the panel"] = now().list!.max - top > 40;
    checks["panels: and leaves the bars clear of the page's top"] = bars().bottom <= frame()!.getBoundingClientRect().top + 1;
  }
  checks[`${name}: the page ends at the window's`] = Math.abs(frame()!.getBoundingClientRect().bottom - window.innerHeight) < 1;
  for (let i = 0; i < 16; i++) await swipe(190, middle - 100, 300);
  await tools.__shot(`${name}-top`);
  checks[`${name}: its top can be reached`] = now().page.top < 1 && bars().top >= -1;
});

const fit = () => Array.from(document.querySelectorAll<HTMLElement>("[data-testid='playground-bars'] button")).find((el) => el.getAttribute("aria-label") === "Fit to screen" || el.textContent === "Fit");

export const verifyPinchZoom = () => eachPage({ ...SCENES, wide: WIDE }, async (name, now, checks) => {
  const before = now();
  const top = frame()!.getBoundingClientRect().top;
  const at: Point = [190, 500];
  /** The point of the page under the fingers, as a part of its size. */
  const under = ({ box }: Seen) => [(at[0] - box[0]) / (box[2] - box[0]), (at[1] - top - box[1]) / (box[3] - box[1])];
  const near = (a: number, b: number, by: number) => Math.abs(a - b) <= by;
  const pinch = async (from: number, to: number) => { await tools.__pinch(at, from, to); await wait(400); };

  await pinch(100, 200);
  const big = now();
  await tools.__shot(`${name}-in`);
  const [was, is] = [under(before), under(big)];
  checks[`${name}: fingers apart make it twice as big`] = near((big.box[2] - big.box[0]) / (before.box[2] - before.box[0]), 2, 0.1);
  checks[`${name}: and keep what is under them there`] = near(was[0], is[0], 0.01) && near(was[1], is[1], 0.01);
  checks[`${name}: nothing is laid out again bigger`] = big.laid === before.laid;
  checks[`${name}: Fit shows`] = !!fit();
  await swipe(190, 600, -200);
  checks[`${name}: one finger moves it`] = now().box[1] < big.box[1] - 50 || !!now().list && now().list!.top > (big.list?.top ?? 0) + 20;

  for (let i = 0; i < 4; i++) await pinch(280, 60);
  const small = now();
  await tools.__shot(`${name}-out`);
  checks[`${name}: fingers together show all of it`] = small.box[0] >= -1 && small.box[2] <= small.width + 1 && small.box[1] >= -1 && small.box[3] <= small.height + 1;
  checks[`${name}: nothing is laid out again smaller`] = small.laid === before.laid;
  if (small.button) {
    await tools.__tap(small.button[0], small.button[1] + frame()!.getBoundingClientRect().top);
    checks[`${name}: a button takes a tap`] = await until(() => now().taps === "1", 2_000);
  }
  if (name === "wide") {
    fit()?.click();
    await until(() => !fit(), 2_000);
  } else await pinch(100, 100 * (before.box[2] - before.box[0]) / (small.box[2] - small.box[0]));
  await wait(300);
  checks[`${name}: back at its own size it is as it was made`] = !fit() && now().styles === before.styles && now().laid === before.laid;
  if (Object.entries(checks).some(([key, ok]) => key.startsWith(name) && !ok)) {
    const brief = ({ laid, ...rest }: Seen) => ({ ...rest, laid: laid.slice(0, 60) });
    console.warn(JSON.stringify({ name, before: brief(before), big: brief(big), small: brief(small), after: brief(now()) }));
  }
});

/**
 * Presses each form's button once it is asked to, and tells the check what became
 * of the page. It counts only the page's own policy: the app's, which the frame
 * inherits, also reports a form for another site. Each save differs from the one
 * before, as the viewer isn't told of one that changes nothing.
 */
const FORMS = `<!doctype html><html><head><title>Forms</title></head><body>
<form id="handled"><input name="who" value="Handled text"><button>Save</button></form>
<form id="unhandled" action="${window.location.origin}/form-sent"><input name="who"><button>Send</button></form>
<form id="posted" method="post" action="https://other.example.com/form-sent"><input name="who" value="Posted text"><button>Send</button></form>
<dialog open><form method="dialog"><button id="close">Close</button></form></dialog>
<script>var load=Math.random(),stopped=0,$=function(id){return document.getElementById(id)};
addEventListener("securitypolicyviolation",function(e){if(e.originalPolicy==="form-action 'none'")stopped++});
$("handled").addEventListener("submit",function(e){e.preventDefault();localStorage.setItem("who",e.target.who.value);e.target.who.value+="!"});
$("unhandled").who.value="Typed text";
addEventListener("message",function(e){var id=e.data&&e.data.press;if(id==="script")$("posted").submit();else if(id)($(id).tagName==="FORM"?$(id).querySelector("button"):$(id)).click()});
requestAnimationFrame(function tell(){requestAnimationFrame(tell);top.postMessage({probe:true,load:load,stopped:stopped,text:$("unhandled").who.value,dialog:document.querySelector("dialog").open},"*")})</script></body></html>`;

/** TASK-5099: a form the page's own code handles saves; one it doesn't leaves the page, and what was typed, where they are. */
export async function verifyForms() {
  const saves: unknown[] = [];
  const listen = ({ data }: MessageEvent) => { if (data?.type === STORAGE_SAVE) saves.push(data.value); };
  window.addEventListener("message", listen);
  try {
    // The second starts with a tag that only looks like a head.
    const pages = { page: FORMS, fragment: `<head-banner>Hi</head-banner>${FORMS.slice(FORMS.indexOf("<form"))}` };
    return await eachPage(pages, async (name, seen, checks) => {
      saves.length = 0;
      const now = () => seen() as unknown as { load: number; stopped: number; text: string; dialog: boolean };
      const press = async (id: string) => { frame()!.contentWindow!.postMessage({ press: id }, "*"); await wait(1_000); };
      const { load } = now();
      await press("handled");
      checks[`${name}: a form the page handles saves`] = saves.includes("Handled text");
      await press("close");
      checks[`${name}: a form that closes a dialog closes it`] = !now().dialog;
      for (const [index, id] of ["unhandled", "posted", "script"].entries()) {
        await press(id);
        checks[`${name}, ${id}: the form is stopped`] = now().stopped === index + 1;
      }
      // Still the same page and still running: it answers a press made after the last form.
      saves.length = 0;
      await press("handled");
      checks[`${name}: the page is still there`] = now().load === load && saves.length === 1;
      checks[`${name}: and so is what was typed`] = now().text === "Typed text";
      await tools.__shot(`forms-${name}`);
    });
  } finally {
    window.removeEventListener("message", listen);
  }
}
