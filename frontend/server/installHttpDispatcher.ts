// Every server-side fetch() goes through the undici package's dispatcher, not the
// copy bundled with Node 24 (TASK-2429). The bundled undici 7.x asserts inside
// Parser.finish when a peer closes a `Connection: close` response while the
// body parser is paused by backpressure, and that assertion is thrown from a
// socket 'end' handler, so it kills the whole process. undici 8 resumes and
// drains the paused parser instead. setGlobalDispatcher also installs undici's
// legacy-API wrapper, which is what Node's built-in fetch reads, so call sites
// keep using the global fetch. Imported near the top of index.ts so it is in
// place before the server makes any request.
import { Agent, setGlobalDispatcher } from "undici";

setGlobalDispatcher(new Agent());
