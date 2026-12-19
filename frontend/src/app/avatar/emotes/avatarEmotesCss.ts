/* TASK-3574: styles for the emote mark, injected by AvatarEmoteMark (no CSS
   import, so node tests can load the avatar page). */
export const AVATAR_EMOTE_CSS = `
.avatar-emote {
  position: absolute;
  left: 0;
  top: 0;
  width: 72px;
  height: 58px;
  pointer-events: none;
  opacity: 0;
  transition: opacity 260ms ease;
  will-change: transform, opacity;
  z-index: 5;
}
.avatar-emote[data-visible="true"] { opacity: 1; }
.avatar-emote svg { width: 100%; height: 100%; overflow: visible; }

.avatar-emote-pop { transform-box: fill-box; transform-origin: center; opacity: 1; transform: scale(1); animation: avatar-emote-pop 420ms ease-out backwards; }
.avatar-emote-d1 { animation-delay: 120ms; }
.avatar-emote-d2 { animation-delay: 240ms; }
.avatar-emote-dot { animation: avatar-emote-bob 1.2s infinite ease-in-out; }
.avatar-emote-dot.avatar-emote-d1 { animation-delay: 200ms; }
.avatar-emote-dot.avatar-emote-d2 { animation-delay: 400ms; }
.avatar-emote-spin { transform-box: fill-box; transform-origin: center; animation: avatar-emote-spin 1.6s linear infinite; }

@keyframes avatar-emote-pop {
  0% { transform: scale(0); opacity: 0; }
  70% { transform: scale(1.1); opacity: 1; }
  100% { transform: scale(1); opacity: 1; }
}
@keyframes avatar-emote-bob {
  0%, 60%, 100% { transform: translateY(0); opacity: .35; }
  30% { transform: translateY(-4px); opacity: 1; }
}
@keyframes avatar-emote-spin { to { transform: rotate(360deg); } }

@media (prefers-reduced-motion: reduce) {
  .avatar-emote, .avatar-emote * { animation: none !important; transition: none !important; }
}
`;
