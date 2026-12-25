/**
 * Lets the page around a sandboxed frame ask it for a copy of itself
 * (TASK-4097). Only the parent may ask, and the answer goes only to the parent.
 * The copying code (`snapshot.ts`) comes with the request, so a page carries
 * just these few lines until someone wants a picture of it.
 */
export const CAPTURE_REQUEST = "playground:capture";
export const CAPTURE_REPLY = "playground:captured";

export const CAPTURE_LISTENER = `<script>addEventListener("message",function(e){var d=e.data;`
  + `if(e.source!==parent||!d||d.type!==${JSON.stringify(CAPTURE_REQUEST)}||typeof d.source!=="string")return;`
  + `var s=document.createElement("script");s.textContent="("+d.source+")("+JSON.stringify({id:d.id,prefix:d.prefix,source:d.source,listener:d.listener})+")";`
  + `document.documentElement.append(s);s.remove();});</script>`;
