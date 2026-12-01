import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// routes.tsx reads import.meta.env (Vite) at load, so guard its source instead.
const source = readFileSync(new URL("./routes.tsx", import.meta.url), "utf8");

test("unknown URLs hit a NotFound catch-all inside AppLayout (not a blank page)", () => {
  assert.match(source, /import NotFound from "@\/app\/not-found";/);
  const appLayout = source.indexOf("element: <AppLayout />");
  const catchAll = source.indexOf('{ path: "*", element: <NotFound /> }');
  assert.ok(appLayout >= 0 && catchAll > appLayout, "catch-all is declared under AppLayout");
  // It must be AppLayout's last child: nothing but closing brackets follows it.
  assert.match(source.slice(catchAll), /^\{ path: "\*", element: <NotFound \/> \},\s*\],\s*\},\s*\],\s*\},\s*\];/);
});
