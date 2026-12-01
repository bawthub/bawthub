import { createHash } from "node:crypto";
import { html, raw } from "hono/html";
import { TASK_STATUS_INFO } from "../../../src/lib/taskStatuses";
import type { loadInspectionTasks } from "./inspectionTasks";

const styles = `
:root { color-scheme: dark; background: #10141e; color: #f0f3fb; }
* { box-sizing: border-box; }
body { margin: 0; font: 1rem/1.5 system-ui, sans-serif; }
main { max-width: 48rem; margin: 0 auto; padding: clamp(1rem, 5vw, 3rem); }
header { border-top: 3px solid #92bbff; padding-block: 1.25rem; }
h1, h2, p, dl, dd { margin: 0; }
h1 { font-size: 2.25rem; line-height: 1.1; }
.eyebrow, .muted, dt { color: #b4c1d7; }
.eyebrow { font-size: .875rem; font-weight: 700; letter-spacing: .09em; text-transform: uppercase; }
header p + h1, header h1 + p { margin-top: .5rem; }
ul { display: grid; gap: .75rem; list-style: none; margin: 0; padding: 0; }
li, .empty { background: #1c2433; border: 1px solid #3d4b65; border-radius: .75rem; padding: 1rem; }
li { overflow-wrap: anywhere; }
.id { font: .875rem/1.5 ui-monospace, monospace; color: #a8cbff; }
h2 { font-size: 1.125rem; margin-block: .25rem .75rem; }
dl { display: flex; flex-wrap: wrap; gap: .5rem 1.25rem; font-size: .875rem; }
dl div { display: flex; align-items: baseline; gap: .375rem; }
dd { font-weight: 700; }
`;
const styleHash = createHash("sha256").update(styles).digest("base64");
const policy = `default-src 'none'; style-src 'sha256-${styleHash}'; base-uri 'none'; form-action 'none'`;
const priorityLabels = { URGENT: "Urgent", HIGH: "High", MEDIUM: "Medium", LOW: "Low", NONE: "None" };

type TaskRows = Awaited<ReturnType<typeof loadInspectionTasks>>;

/** Fixed credential-free markup for a private renderer. No route or app shell. */
export function renderInspectionTasks(rows: readonly TaskRows[number][]): string {
  const trimmedTitle = (title: string) => title.length > 240 ? `${title.slice(0, 239)}…` : title;
  return html`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="${policy}">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Tasks · BawtHub inspection</title>
  <style>${raw(styles)}</style>
</head>
<body>
  <main>
    <header>
      <p class="eyebrow">BawtHub · Read-only inspection</p>
      <h1>Tasks</h1>
      <p class="muted">Recent assigned tasks linked to this account and bot.</p>
    </header>
    ${rows.length === 0 ? html`<p class="empty">No linked tasks to show.</p>` : html`
      <ul aria-label="Assigned tasks">
        ${rows.map(({ shortId, title, status, priority }) => html`
          <li>
            <p class="id">${shortId}</p>
            <h2>${trimmedTitle(title)}</h2>
            <dl>
              <div><dt>Status</dt><dd>${TASK_STATUS_INFO[status].label}</dd></div>
              <div><dt>Priority</dt><dd>${priorityLabels[priority]}</dd></div>
            </dl>
          </li>`)}
      </ul>`}
  </main>
</body>
</html>`.toString();
}
