import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MoveErrorAlert } from "./MoveErrorAlert";

test("a failed move pins with the pager tabs instead of sliding off with the chrome", () => {
  const html = renderToStaticMarkup(createElement(MoveErrorAlert, { message: "Move failed", onDismiss: () => {} }));
  // "slide" parts end behind the app nav and go inert once the chrome is off.
  assert.match(html, /^<div data-mobile-chrome="pin"[^>]* role="alert"/);
  assert.match(html, /Move failed/);
  assert.match(html, /aria-label="Dismiss"/);
});
