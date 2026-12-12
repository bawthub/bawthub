import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_ZOOM, MIN_ZOOM, clampZoom, fillsViewer, pinchZoom, scrollToKeep } from "./usePinchZoom";

test("web pages, images, media and PDFs fill the viewer; documents and text flow", () => {
  for (const kind of ["html", "image", "video", "audio", "pdf", "file"]) assert.equal(fillsViewer(kind), true, kind);
  for (const kind of ["markdown", "text"]) assert.equal(fillsViewer(kind), false, kind);
});

test("zoom stays between fit-to-screen and the maximum", () => {
  assert.equal(clampZoom(0.4), MIN_ZOOM);
  assert.equal(clampZoom(9), MAX_ZOOM);
  assert.equal(clampZoom(2.5), 2.5);
  assert.equal(clampZoom(Number.NaN), MIN_ZOOM);
});

test("spreading the fingers to twice the distance doubles the zoom", () => {
  assert.equal(pinchZoom(1, 100, 200), 2);
  assert.equal(pinchZoom(2, 100, 150), 3);
  assert.equal(pinchZoom(2, 100, 25), MIN_ZOOM);
  assert.equal(pinchZoom(1.5, 0, 50), 1.5);
});

test("the point between the fingers stays under them", () => {
  // Content x=150 sat at screen x=100 with scroll 50 at zoom 1. At zoom 2 it is
  // at 300 in the scroll area; keeping it at screen x=100 needs scroll 200.
  assert.equal(scrollToKeep(150, 2, 100), 200);
  // Fingers moved to x=180 while pinching: the content follows them (pan).
  assert.equal(scrollToKeep(150, 2, 180), 120);
  // Never scrolls past the start.
  assert.equal(scrollToKeep(10, 1, 100), 0);
});
