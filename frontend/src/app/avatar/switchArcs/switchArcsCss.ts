/* TASK-4827: styles for the bot-switch light and name (no CSS import, so node
   tests can load the avatar page). */
export const SWITCH_ARCS_CSS = `
.switch-arcs { position: absolute; inset: 0; overflow: hidden; pointer-events: none; }
.switch-arcs-front { z-index: 5; }
.switch-light { position: absolute; left: 0; top: 0; opacity: 0; transform-origin: 50% 64%; will-change: transform, opacity; }
.switch-glow { position: absolute; inset: 0; opacity: .2; background: radial-gradient(ellipse closest-side at 50% 51%, var(--ink), color-mix(in srgb, var(--ink) 57%, transparent) 56%, transparent 100%); }
.switch-light svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
.switch-light path { fill: none; stroke-linecap: round; vector-effect: non-scaling-stroke; }
.switch-mist { opacity: .4; filter: blur(4px); }
.switch-mist path { stroke-width: 9; }
.switch-lines { filter: drop-shadow(0 0 6px var(--ink)); }
.switch-title { position: absolute; left: 0; top: 0; width: max-content; opacity: 0; display: flex; justify-content: center; align-items: center; will-change: transform, opacity; }
.switch-title::before, .switch-title::after { content: ""; flex: 0 1000 auto; width: var(--line); min-width: 0; height: 1px; background: linear-gradient(90deg, transparent, var(--ink)); }
.switch-title::after { transform: rotate(180deg); }
.switch-name { display: flex; min-width: 0; align-items: center; white-space: nowrap; padding: 4px 14px 4px 6px; border-radius: 100px; background: #081328f5; border: 1px solid color-mix(in srgb, var(--ink) 70%, white 18%); box-shadow: 0 6px 19px #030b1f83, 0 0 14px color-mix(in srgb, var(--ink) 26%, transparent); }
.switch-name > span { font-size: var(--type); font-weight: 650; letter-spacing: -.015em; }
`;
