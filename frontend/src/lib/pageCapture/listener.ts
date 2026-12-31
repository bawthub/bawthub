/**
 * Lets the page around a sandboxed frame ask it for a copy of itself
 * (TASK-4097). Only the parent may ask, and the answer goes only to the parent.
 * The copying code (`snapshot.ts`) comes with the request, so a page carries
 * just these few lines until someone wants a picture of it.
 */
export const CAPTURE_REQUEST = "playground:capture";
export const CAPTURE_REPLY = "playground:captured";

// A classic script's var or function named parent can replace window.parent.
// Run before page code, without preventing the page from using that name.
export const REMEMBER_VIEWER = `if(!Object.prototype.hasOwnProperty.call(window,"__bhViewer"))Object.defineProperty(window,"__bhViewer",{value:window.parent});`;

export const CAPTURE_LISTENER = `<script>${REMEMBER_VIEWER}window.addEventListener("message",function(e){var d=e.data;`
  + `if(e.source!==window.__bhViewer||!d||d.type!==${JSON.stringify(CAPTURE_REQUEST)}||typeof d.source!=="string")return;`
  + `var s=document.createElement("script");s.textContent="("+d.source+")("+JSON.stringify({id:d.id,prefix:d.prefix,source:d.source,listener:d.listener})+")";`
  + `document.documentElement.append(s);s.remove();});</script>`;
