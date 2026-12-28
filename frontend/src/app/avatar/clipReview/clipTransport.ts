/**
 * A touch screen whose shorter side is under 600 px, whichever way it is turned.
 * Any touch counts: some phones (Samsung Fold) report a mouse as the main pointer.
 */
export const PHONE_QUERY = "(any-pointer:coarse) and (max-device-width:599px), (any-pointer:coarse) and (max-device-height:599px)";

/** Where nothing can hover, and on every phone, the bar is always on screen. */
export const ALWAYS_SHOWN_QUERY = `(hover:none), (pointer:coarse), ${PHONE_QUERY}`;

// Scoped here so the lightweight desktop overlay uses the same bar as /avatar.
export const clipTransportStyles = `
[data-clip-review] { container-type:inline-size; opacity:0; pointer-events:none; transition:opacity .15s }
html[data-desktop-hover] [data-clip-review], [data-clip-review][data-shown], [data-clip-review][data-dragging],
html:not([data-desktop-avatar]) [data-avatar-root]:hover [data-clip-review],
html:not([data-desktop-avatar]) [data-clip-review]:focus-within { opacity:1; pointer-events:auto }
@media ${ALWAYS_SHOWN_QUERY} { html:not([data-desktop-avatar]) [data-clip-review] { opacity:1; pointer-events:auto } }
/* The desktop window stops getting mouse events once the cursor leaves the
   model, so :hover and focus never clear there; only the app's hover flag counts. */
[data-clip-row] {
  display:flex; align-items:center; gap:4px; padding:5px; border-radius:10px;
  background:rgba(16,20,48,.94); border:1px solid rgba(138,124,255,.45); box-shadow:0 10px 28px #07081744;
}
/* Beside a phone's keyboard there is only room for the form, which names the clip. */
html[data-soft-keyboard] [data-clip-row] { display:none }
/* Sideways, the app's bars fold away while typing (globals.css): the form gets their room. */
html[data-typing-short] [data-clip-review] { --app-nav-cover:0px; --event-row-offset:0px; --ops-strip-offset:0px }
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
  [data-clip-row] { display:grid; grid-template-columns:auto minmax(0,1fr) auto; gap:3px }
  [data-clip-row] [data-clip-grip] { grid-row:1; grid-column:1; min-width:0; width:32px; height:44px }
  [data-clip-row] .clip-name { grid-row:1; grid-column:2; align-self:center; padding:0 4px }
  [data-clip-row] .clip-tools { grid-row:1; grid-column:3; border:none; margin:0; padding:0 }
  [data-clip-row] .clip-tools button { height:44px }
  [data-clip-row] .clip-keys { grid-column:1/-1; grid-row:2 }
  [data-clip-row] .clip-keys button { flex:1 }
}
/* A small phone with the bot bar open: an edited clip's fifth button would leave its name no room.
   That button also says the clip is edited, so the tag beside the name can go. */
@container (max-width:310px) {
  [data-clip-row] [data-clip-edited] { display:none !important }
  [data-clip-row] .clip-tools:has(> :nth-child(5)) button { min-width:36px }
}
`;
