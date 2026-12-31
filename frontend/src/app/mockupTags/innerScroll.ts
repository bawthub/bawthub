import { REMEMBER_VIEWER } from "@/lib/pageCapture/listener";
import { watchPinch } from "./watchPinch";

/** A mockup's screen to the page around it: how far down the reader is inside it (TASK-4088). */
export const SCREEN_SCROLL = "bh-screen:scroll";
/** And that Escape was pressed in it, which the page around it can't hear (TASK-4813). */
export const SCREEN_ESCAPE = "bh-screen:escape";
/** And a `Pinch` on it, which zooms the page around it (TASK-5027). */
export const SCREEN_PINCH = "bh-screen:pinch";

/**
 * Script source: `watchInner(send, own)` calls `send(top)` as the reader
 * scrolls a panel, and the document too when `own`. Scrolling the page does by
 * itself, like a chat opening at its end, doesn't count until the reader has
 * touched it. A click that takes the scrolled panel away counts as its top.
 */
export const WATCH_INNER_SCROLL = `function watchInner(send,own){var used=false,at=null,tops=new WeakMap();`
  + `["wheel","touchmove","pointerdown","keydown"].forEach(function(t){window.addEventListener(t,function(){used=true},{capture:true,passive:true})});`
  + `window.addEventListener("scroll",function(e){var page=e.target===document;if(page&&!own)return;var el=page?document.scrollingElement:e.target;`
  // A sideways scroll keeps its top, so it says nothing.
  + `var y=el.scrollTop,was=tops.get(el)||0;tops.set(el,y);if(!used||y===was)return;at=el;send(y)},{capture:true,passive:true});`
  + `window.addEventListener("click",function(){setTimeout(function(){if(at&&(!at.isConnected||!at.scrollTop)){at=null;send(0)}},100)});}`;

/** For a screen's own document. A new state starts at its top, so loading says so. */
export const SCREEN_SCRIPT = `<script>${REMEMBER_VIEWER}(function(){${WATCH_INNER_SCROLL}`
  + `function send(y){window.__bhViewer.postMessage({type:${JSON.stringify(SCREEN_SCROLL)},y:y},"*")}watchInner(send,true);send(0);`
  + `document.documentElement.style.touchAction="pan-x pan-y";(${watchPinch})(function(p){window.__bhViewer.postMessage({type:${JSON.stringify(SCREEN_PINCH)},pinch:p},"*")});`
  // This runs before the mockup's own scripts, so wait until they have had the key: one they handle is theirs.
  + `window.addEventListener("keydown",function(e){if(e.key==="Escape")setTimeout(function(){if(!e.defaultPrevented)window.__bhViewer.postMessage({type:${JSON.stringify(SCREEN_ESCAPE)}},"*")})});`
  // A drawn screen's links lead nowhere; followed, they would replace it with an error page (TASK-4276).
  + `document.addEventListener("click",function(e){if(e.target.closest&&e.target.closest("a[href]"))e.preventDefault()})})()</script>`;
