// Scoped here so the lightweight desktop overlay uses the same bar as /avatar.
export const clipTransportStyles = `
[data-clip-review] { container-type:inline-size; opacity:0; pointer-events:none; transition:opacity .15s }
html[data-desktop-hover] [data-clip-review], [data-clip-review][data-shown], [data-clip-review][data-dragging],
html:not([data-desktop-avatar]) [data-avatar-root]:hover [data-clip-review],
html:not([data-desktop-avatar]) [data-clip-review]:focus-within { opacity:1; pointer-events:auto }
@media (hover:none), (pointer:coarse) { html:not([data-desktop-avatar]) [data-clip-review] { opacity:1; pointer-events:auto } }
/* The desktop window stops getting mouse events once the cursor leaves the
   model, so :hover and focus never clear there; only the app's hover flag counts. */
[data-clip-row] {
  display:flex; align-items:center; gap:4px; padding:5px; border-radius:10px;
  background:rgba(16,20,48,.94); border:1px solid rgba(138,124,255,.45); box-shadow:0 10px 28px #07081744;
}
[data-clip-row] .clip-name { flex:1; min-width:0; padding:0 7px; font-size:var(--text-body); line-height:19px; font-variant-numeric:tabular-nums }
[data-clip-row] .clip-name > * { display:block; overflow:hidden; white-space:nowrap; text-overflow:ellipsis }
[data-clip-row] .clip-name strong { font-weight:600 }
[data-clip-row] .clip-name span { color:#c0c7eb; font-size:var(--text-caption) }
[data-clip-row] .clip-keys, [data-clip-row] .clip-tools { display:flex; gap:4px }
[data-clip-row] button {
  display:flex; flex-direction:column; align-items:center; justify-content:center; gap:2px;
  cursor:pointer; color:inherit; border:0; border-radius:6px; background:#ffffff0a;
  min-width:44px; height:48px; padding:0 4px; font-family:inherit; font-weight:500; font-size:var(--text-caption); line-height:1.15;
}
[data-clip-row] .clip-keys button:last-child { min-width:52px }
[data-clip-row] .clip-tools { border-left:1px solid #888dc04d; padding-left:6px; margin-left:3px }
[data-clip-row] .clip-tools button { font-size:16px; background:transparent }
[data-clip-row] button:disabled { opacity:.45; cursor:default }
[data-clip-row] button:enabled:hover, [data-clip-row] button[aria-pressed=true] { background:#8a7cff47 }
[data-clip-row] .clip-keys button[aria-pressed=true] { box-shadow:inset 0 0 0 1px #a99cffcc; cursor:default }
[data-clip-row] button:focus-visible { outline:2px solid #c2bcff }
[data-clip-row] button:enabled:active { background:#7671c9 }
@container (max-width:492px) {
  [data-clip-row] { display:grid; grid-template-columns:minmax(0,1fr) auto; gap:3px }
  [data-clip-row] .clip-tools { grid-row:1; grid-column:2; border:none; margin:0; padding:0 }
  [data-clip-row] .clip-tools button { height:44px }
  [data-clip-row] .clip-keys { grid-column:1/-1; grid-row:2 }
  [data-clip-row] .clip-keys button { flex:1 }
}
@container (311px <= width <= 492px) {
  [data-clip-row] .clip-name { display:flex; align-items:center; gap:8px }
  [data-clip-row] .clip-name span { flex:none; max-width:50% }
}
`;
