/**
 * `<bh-page>`: the scaffolding around a full-page mockup (TASK-3876). A phone
 * and a desktop frame side by side, plus a picker when the page has states.
 * Each frame is its own document, so the app's viewport breakpoints, fixed bars
 * and scrolling behave as on that device. The mockup's content is never styled here.
 */
import { CAPTURE_LISTENER } from "@/lib/pageCapture/listener";
import { Button } from "@/lib/ui/Button";
import { FRAME_HEAD_END, PHONE_BAR, type PageState } from "./expand";
import { SCREEN_SCRIPT } from "./innerScroll";

const DEVICES = { phone: { label: "Phone", width: 390, height: 844 }, desktop: { label: "Desktop", width: 1440, height: 900 } } as const;
type Device = keyof typeof DEVICES;

/**
 * What the app shell measures at runtime. The page's content clears the menu
 * and the bot rail exactly as DashboardLayout does.
 */
const SHELL: Record<Device, string> = {
  phone: ":root{--app-top-bar-height:50px;--app-nav-height:50px;--app-bot-rail-width:0px}",
  desktop: ":root{--app-top-bar-height:49px;--app-nav-height:49px;--app-bot-rail-width:45px}",
};
const SHELL_BODY = "body:has(.app-primary-nav){padding-top:var(--app-nav-height);padding-right:var(--app-bot-rail-width)}body.app-page-background{background-attachment:fixed}";
/** On a phone a screen fills the width, so a swipe that ends a panel has to carry on to the page around it. */
const SWIPE_ON = "*{overscroll-behavior-y:auto!important}";

/**
 * Below 900px, where the frames stack, the note keeps to two lines and the
 * states to one row that scrolls sideways, so the mockup starts near the top (TASK-4103).
 *
 * The frame's scale is width over device width. Safari gets `tan(atan2(…))` wrong unless the angle is a typed property.
 *
 * A mockup's own `html,body{height:100%;overflow:hidden}` is for its screens. It also reaches the page
 * around them, which must still scroll or whatever is below the first screenful can't be reached (TASK-5027).
 */
const CSS = `
html:has(.bh-page),html:has(.bh-page) body{height:auto!important;max-height:none!important;overflow:visible!important}
@property --bh-fit{syntax:"<angle>";inherits:false;initial-value:45deg}
.bh-page{display:flex;flex-direction:column;gap:12px;padding:16px}
.bh-page [data-bh-state][aria-pressed=true]{border-color:var(--focus-border);background:rgba(59,130,246,.3);color:#fff}
.bh-page .bh-more{align-self:flex-start;margin:-12px 0 -12px -4px}
.bh-page .bh-more[hidden]{display:none}
.bh-states{display:flex;flex-wrap:wrap;gap:8px}
@media (max-width:899.98px){
.bh-note:not(.bh-open){display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}
.bh-states{position:relative;flex-wrap:nowrap;margin-inline:-16px;padding-inline:16px;overflow-x:auto;overscroll-behavior-x:contain;scrollbar-width:thin}
.bh-states>*{flex-shrink:0;white-space:nowrap}
}
@media (max-width:899.98px) and (pointer:coarse){.bh-states{scrollbar-width:none}}
@media (min-width:900px){.bh-page .bh-more{display:none}}
.bh-frames{display:grid;gap:16px;align-items:start}
@media (min-width:900px){.bh-frames.bh-both{grid-template-columns:minmax(260px,390px) minmax(0,1440px)}}
.bh-screen{container-type:inline-size;position:relative;width:100%;overflow:hidden;border:1px solid var(--border-emphasis);border-radius:12px}
.bh-screen iframe{position:absolute;inset:0 auto auto 0;border:0;transform-origin:0 0;transform:scale(tan(var(--bh-fit)))}
.bh-phone .bh-screen{max-width:390px;aspect-ratio:390/844}
.bh-phone iframe{width:390px;height:844px;--bh-fit:atan2(100cqw,390px)}
.bh-desktop .bh-screen{max-width:1440px;aspect-ratio:1440/900}
.bh-desktop iframe{width:1440px;height:900px;--bh-fit:atan2(100cqw,1440px)}
`;

/**
 * Keeps the picked state in view with the next one cut off at the row's edge,
 * so it's clear there are more. Moves the row no further than that takes.
 */
const STATE_ROW = `function stateRow(row){var all=[].slice.call(row.children);
function left(b){return b.offsetLeft}
function cut(at){var edge=at+row.clientWidth;return edge>=row.scrollWidth-1||all.some(function(b){return edge-left(b)>=20&&left(b)+b.offsetWidth-edge>=12})}
function settle(smooth){row.style.gap='';if(row.scrollWidth<=row.clientWidth)return;
for(var gap=9;gap<=24&&!cut(0);gap++)row.style.gap=gap+'px';
var max=row.scrollWidth-row.clientWidth,b=row.querySelector('[aria-pressed=true]'),next=b.nextElementSibling;
var hi=Math.min(max,Math.max(0,left(b)-16)),lo=Math.min(hi,next?Math.max(0,left(next)+28-row.clientWidth):max);
var from=Math.min(hi,Math.max(lo,row.scrollLeft)),to=from;
for(var d=0;d<=hi-lo;d++){if(from+d<=hi&&cut(from+d)){to=from+d;break}if(from-d>=lo&&cut(from-d)){to=from-d;break}}
row.scrollTo({left:to,behavior:smooth&&!matchMedia('(prefers-reduced-motion: reduce)').matches?'smooth':'instant'})}
var sizes=new ResizeObserver(function(){settle(false)});sizes.observe(row);all.forEach(function(b){sizes.observe(b)});
return settle}`;

/** "Read all" shows only while two lines cut the note short. */
const NOTE = `function noteFold(note,more){function fit(){var open=note.classList.contains('bh-open');note.classList.remove('bh-open');
more.hidden=note.scrollHeight<=note.clientHeight+1;note.classList.toggle('bh-open',open)}
more.addEventListener('click',function(){var open=note.classList.toggle('bh-open');more.setAttribute('aria-expanded',String(open));more.textContent=open?'Show less':'Read all'});
new ResizeObserver(fit).observe(note)}`;

/**
 * Later states are kept as their bodies; the first frame already holds the shared head.
 * Each pick gets a new frame: reloading the old one would add a step to the browser's Back (TASK-4273).
 */
const SCRIPT = `(function(){${STATE_ROW}${NOTE}var end=${JSON.stringify(FRAME_HEAD_END)};document.querySelectorAll('.bh-page').forEach(function(page){
var note=page.querySelector('.bh-note'),row=page.querySelector('.bh-states'),settle=row&&stateRow(row);
if(note)noteFold(note,page.querySelector('.bh-more'));
var buttons=page.querySelectorAll('[data-bh-state]'),heads={};
page.querySelectorAll('iframe[data-bh-device]').forEach(function(f){var s=f.getAttribute('srcdoc');heads[f.dataset.bhDevice]=s.slice(0,s.indexOf(end)+end.length)});
buttons.forEach(function(b){b.addEventListener('click',function(){
buttons.forEach(function(o){o.setAttribute('aria-pressed',String(o===b))});settle(true);
page.querySelectorAll('iframe[data-bh-device]').forEach(function(f){var next=f.cloneNode();next.srcdoc=heads[f.dataset.bhDevice]+b.getAttribute('data-bh-'+f.dataset.bhDevice);f.replaceWith(next)});
})})})})()`;

const afterHead = (html: string) => html.slice(html.indexOf(FRAME_HEAD_END) + FRAME_HEAD_END.length);
const withShell = (html: string, device: Device) => html.replace(FRAME_HEAD_END, () => `<style>${SHELL[device]}${SHELL_BODY}${SWIPE_ON}</style>${device === "phone" ? PHONE_BAR : ""}${SCREEN_SCRIPT}${CAPTURE_LISTENER}${FRAME_HEAD_END}`);

export function PageFrames({ title, note, only, states }: { title?: string; note?: string; only?: string; states: PageState[] }) {
  const devices = (Object.keys(DEVICES) as Device[]).filter((device) => !only || device === only);
  if (!devices.length) throw new Error('only="phone" or only="desktop"');
  return (
    <div className="bh-page">
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      {title && <h1 className="text-title font-semibold text-white">{title}</h1>}
      {note && <p className="bh-note text-body text-white/70">{note}</p>}
      {note && (
        <button type="button" aria-expanded={false} hidden
          className="bh-more flex min-h-11 items-center rounded-md px-1 text-body text-sky-300 hover:text-sky-200">Read all</button>
      )}
      {states.length > 1 && (
        <div role="group" aria-label="State" className="bh-states">
          {states.map((state, index) => (
            <Button key={state.name} className="touch-target" aria-pressed={index === 0} data-bh-state={state.name}
              data-bh-phone={afterHead(state.phone)} data-bh-desktop={afterHead(state.desktop)}>
              {state.name}
            </Button>
          ))}
        </div>
      )}
      <div className={`bh-frames${devices.length > 1 ? " bh-both" : ""}`}>
        {devices.map((device) => (
          <figure key={device} className={`bh-${device}`}>
            <figcaption className="mb-1 text-caption text-white/60">{DEVICES[device].label} · {DEVICES[device].width}</figcaption>
            <div className="bh-screen">
              <iframe data-bh-device={device} title={`${title ?? "Mockup"}, ${DEVICES[device].label.toLowerCase()}`} srcDoc={withShell(states[0][device], device)} />
            </div>
          </figure>
        ))}
      </div>
      {(note || states.length > 1) && <script dangerouslySetInnerHTML={{ __html: SCRIPT }} />}
    </div>
  );
}
