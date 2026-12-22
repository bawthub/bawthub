import assert from "node:assert/strict";
import { test } from "node:test";
import { appStyleHead, rootVariables, wantsAppStyles, withAppStyles } from "./appStyled";

const app = { css: ".bg-panel{background:#111}", background: "rgb(2, 6, 23)", color: "rgb(226, 232, 240)", fontFamily: "Inter, sans-serif" };

test("only the bawthub-styles=app meta opts in", () => {
  assert.equal(wantsAppStyles('<head><meta name="bawthub-styles" content="app"></head>'), true);
  assert.equal(wantsAppStyles("<meta content='app' name='bawthub-styles' />"), true);
  assert.equal(wantsAppStyles("<META NAME=bawthub-styles CONTENT=app>"), true);
  assert.equal(wantsAppStyles("<html><body><p>plain</p></body></html>"), false);
  assert.equal(wantsAppStyles('<meta name="bawthub-styles" content="apple">'), false);
  assert.equal(wantsAppStyles('<meta name="bawthub-stylesx" content="app">'), false);
  assert.equal(wantsAppStyles('<meta name="viewport" content="app">'), false);
});

test("app styles go in ahead of the artifact's own styles and after the doctype", () => {
  const doc = '<!doctype html><html><head><meta name="bawthub-styles" content="app"><style>p{}</style></head><body></body></html>';
  const out = withAppStyles(doc, app);
  assert.ok(out.startsWith("<!doctype html><html><head><style data-playground-app-styles"));
  assert.ok(out.indexOf("data-playground-app-styles") < out.indexOf("<style>p{}"));
  assert.ok(withAppStyles("<!DOCTYPE html><p>x</p>", app).startsWith("<!DOCTYPE html><style"));
  assert.ok(withAppStyles("<p>x</p>", app).startsWith("<style data-playground-app-styles"));
  assert.ok(withAppStyles("<html lang=en><body><header>h</header></body></html>", app).startsWith("<html lang=en><style"));
});

test("the trusted CSS can't close its style element and unsafe body values fall back", () => {
  const head = appStyleHead({ ...app, css: "a{}</style><script>x()</script>", background: "red;}</style>" });
  assert.ok(!head.includes("</style><script>"));
  assert.ok(head.includes("background:#0b1220"));
  assert.ok(head.includes("overflow:auto"), "the frame must scroll despite the app's overflow clip");
});

test("runtime theme variables are copied from <html> inline style only", () => {
  const values: Record<string, string> = { "--minimum-text-size": "14px", color: "red", "--evil": "x;}</style>" };
  const style = Object.assign(Object.keys(values), { getPropertyValue: (name: string) => values[name] ?? "" });
  const root = { style } as unknown as HTMLElement;
  assert.equal(rootVariables(root), ":root{--minimum-text-size:14px}");
  assert.equal(rootVariables(null), "");
});

test("the frame fix-up undoes the app shell's scroll lock, overscroll included (TASK-3706)", () => {
  const head = appStyleHead(app);
  const fix = head.slice(head.lastIndexOf("<style>"));
  assert.match(fix, /html\{[^}]*overflow:auto[^}]*overscroll-behavior:auto/);
  assert.match(fix, /body\{[^}]*overscroll-behavior:auto/);
});
