/**
 * `<bh-page>`: the scaffolding around a full-page mockup (TASK-3876). A phone
 * and a desktop frame side by side, plus a picker when the page has states.
 * Each frame is its own document, so the app's viewport breakpoints, fixed bars
 * and scrolling behave as on that device. The mockup's content is never styled here.
 */
import { Button } from "@/lib/ui/Button";
import { FRAME_HEAD_END, type PageState } from "./expand";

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
const SHELL_BODY = "body:has(.app-primary-nav){padding-top:var(--app-nav-height);padding-right:var(--app-bot-rail-width)}body.app-page-background{background-attachment:fixed}.app-primary-nav{--phone-nav-trailing:48px}";
/** A phone's menu opens scrolled to the current section, as AppMainNav does. */
const SHOW_SECTION = `<script>addEventListener("DOMContentLoaded",function(){var s=document.querySelector("[data-active-section]");if(s)s.scrollIntoView({block:"nearest",inline:"nearest"})})</script>`;

const CSS = `
.bh-page{display:flex;flex-direction:column;gap:12px;padding:16px}
.bh-page [data-bh-state][aria-pressed=true]{border-color:var(--focus-border);background:rgba(59,130,246,.3);color:#fff}
.bh-frames{display:grid;gap:16px;align-items:start}
@media (min-width:900px){.bh-frames.bh-both{grid-template-columns:minmax(260px,390px) minmax(0,1440px)}}
.bh-screen{container-type:inline-size;position:relative;width:100%;overflow:hidden;border:1px solid var(--border-emphasis);border-radius:12px}
.bh-screen iframe{position:absolute;inset:0 auto auto 0;border:0;transform-origin:0 0}
.bh-phone .bh-screen{max-width:390px;aspect-ratio:390/844}
.bh-phone iframe{width:390px;height:844px;transform:scale(tan(atan2(100cqw,390px)))}
.bh-desktop .bh-screen{max-width:1440px;aspect-ratio:1440/900}
.bh-desktop iframe{width:1440px;height:900px;transform:scale(tan(atan2(100cqw,1440px)))}
`;

/** Later states are kept as their bodies; the first frame already holds the shared head. */
const SCRIPT = `(function(){var end=${JSON.stringify(FRAME_HEAD_END)};document.querySelectorAll('.bh-page').forEach(function(page){
var buttons=page.querySelectorAll('[data-bh-state]'),heads={};
page.querySelectorAll('iframe[data-bh-device]').forEach(function(f){var s=f.getAttribute('srcdoc');heads[f.dataset.bhDevice]=s.slice(0,s.indexOf(end)+end.length)});
buttons.forEach(function(b){b.addEventListener('click',function(){
buttons.forEach(function(o){o.setAttribute('aria-pressed',String(o===b))});
page.querySelectorAll('iframe[data-bh-device]').forEach(function(f){f.srcdoc=heads[f.dataset.bhDevice]+b.getAttribute('data-bh-'+f.dataset.bhDevice)});
})})})})()`;

const afterHead = (html: string) => html.slice(html.indexOf(FRAME_HEAD_END) + FRAME_HEAD_END.length);
const withShell = (html: string, device: Device) => html.replace(FRAME_HEAD_END, () => `<style>${SHELL[device]}${SHELL_BODY}</style>${device === "phone" ? SHOW_SECTION : ""}${FRAME_HEAD_END}`);

export function PageFrames({ title, note, only, states }: { title?: string; note?: string; only?: string; states: PageState[] }) {
  const devices = (Object.keys(DEVICES) as Device[]).filter((device) => !only || device === only);
  if (!devices.length) throw new Error('only="phone" or only="desktop"');
  return (
    <div className="bh-page">
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      {title && <h1 className="text-title font-semibold text-white">{title}</h1>}
      {note && <p className="text-body text-white/70">{note}</p>}
      {states.length > 1 && (
        <div role="group" aria-label="State" className="flex flex-wrap gap-2">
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
      {states.length > 1 && <script dangerouslySetInnerHTML={{ __html: SCRIPT }} />}
    </div>
  );
}
