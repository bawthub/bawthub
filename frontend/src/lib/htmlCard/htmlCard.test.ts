import assert from "node:assert/strict";
import test from "node:test";
import { emojiizeText, sanitizeMessageContent } from "../chatUtils";
import { mapOutsideCodeFences, splitCodeFences } from "./fences";
import {
  HTML_CARD_CHANNEL,
  HTML_CARD_MAX_BYTES,
  buildCardDocument,
  cardCspDirectives,
  cardSandbox,
  isFenceClosed,
  escapeStyleText,
  parseCardMessage,
  parseCardStyles,
  parseCardTitle,
  utf8ByteLength,
} from "./document";

const card = (body: string, info = "html-card") => `\`\`\`${info}\n${body}\n\`\`\``;

test("fence split preserves every byte and covers tilde/longer/unclosed fences", () => {
  const text = "a :smile:\n````html-card\n```\ninner\n````\nmid\n~~~\nx\n~~~\ntail\n```html-card\nopen";
  const segments = splitCodeFences(text);
  assert.equal(segments.map((s) => s.text).join(""), text);
  assert.deepEqual(segments.map((s) => s.code), [false, true, false, true, false, true]);
  assert.match(segments[1].text, /```\ninner/);
  assert.equal(segments[5].text, "```html-card\nopen");
});

test("prose treatments skip card source but still clean prose", () => {
  const body = "<invoke name=x><parameter>1</parameter></invoke><tool_call>t</tool_call><function_call>f</function_call> :smile: <3 :-)";
  const text = `Hi :smile: <tool_call>leak</tool_call>\n${card(body)}\nbye`;
  const prepared = emojiizeText(sanitizeMessageContent(text));
  assert.ok(prepared.includes(body), "card body must survive byte-for-byte");
  assert.match(prepared, /^Hi 😄 \n/);
  assert.doesNotMatch(prepared.split("```")[0], /tool_call/);
});

test("mapOutsideCodeFences fast path and unclosed fence protection", () => {
  assert.equal(mapOutsideCodeFences("plain", (s) => s.toUpperCase()), "PLAIN");
  assert.equal(mapOutsideCodeFences("p\n```\ncode", (s) => s.toUpperCase()), "P\n```\ncode");
});

test("sandbox attribute never grants origin/top-nav/popups/modals", () => {
  assert.equal(cardSandbox("inert"), "");
  // Forms run the card's own submit code; form-action 'none' (below) stops them being sent.
  assert.equal(cardSandbox("run"), "allow-scripts allow-forms");
  for (const mode of ["inert", "run"] as const) {
    assert.doesNotMatch(cardSandbox(mode), /same-origin|top-navigation|popups|modals|downloads/);
  }
});

test("CSP directive set is structurally exact per mode", () => {
  for (const mode of ["inert", "run"] as const) {
    const d = Object.fromEntries(cardCspDirectives(mode));
    assert.equal(d["default-src"], "'none'");
    for (const k of ["connect-src", "font-src", "media-src", "frame-src", "child-src", "worker-src", "object-src", "base-uri", "form-action"]) {
      assert.equal(d[k], "'none'", `${mode} ${k}`);
    }
    assert.equal(d["img-src"], "data: blob:");
    assert.equal(d["style-src"], "'unsafe-inline'");
    const all = cardCspDirectives(mode).map(([k, v]) => `${k} ${v}`).join(";");
    assert.doesNotMatch(all, /'self'|https?:|unsafe-eval|\*/);
  }
  assert.equal(Object.fromEntries(cardCspDirectives("inert"))["script-src"], "'none'");
  assert.equal(Object.fromEntries(cardCspDirectives("run"))["script-src"], "'unsafe-inline'");
});

test("document puts CSP before any author byte; bootstrap only in run mode", () => {
  const evil = '</script><meta http-equiv="Content-Security-Policy" content="default-src *">';
  for (const mode of ["inert", "run"] as const) {
    const doc = buildCardDocument({ body: "AUTHOR" + evil, mode, instance: "i-1</script>", parentOrigin: "https://dev.example" });
    const csp = doc.indexOf('http-equiv="Content-Security-Policy"');
    assert.ok(csp > 0 && csp < doc.indexOf("AUTHOR"));
    assert.ok(doc.startsWith("<!doctype html>"));
    assert.equal(doc.includes(HTML_CARD_CHANNEL), mode === "run");
    // Instance id is JSON-escaped so it cannot close the bootstrap script.
    if (mode === "run") assert.ok(doc.includes("i-1\\u003c/script\\u003e"));
  }
});

test("message validation is exact", () => {
  const env = { channel: HTML_CARD_CHANNEL, version: 1, instance: "a" };
  assert.deepEqual(parseCardMessage({ ...env, type: "ready" }, "a"), { type: "ready" });
  assert.deepEqual(parseCardMessage({ ...env, type: "resize", height: 300 }, "a"), { type: "resize", height: 300 });
  assert.deepEqual(parseCardMessage({ ...env, type: "error", code: "runtime-error" }, "a"), { type: "error", code: "runtime-error" });
  const bad: unknown[] = [
    null, [], "x", { ...env, type: "ready", extra: 1 }, { ...env, instance: "b", type: "ready" },
    { ...env, version: 2, type: "ready" }, { ...env, type: "resize", height: Number.NaN },
    { ...env, type: "resize", height: Infinity }, { ...env, type: "resize", height: -1 },
    { ...env, type: "resize", height: 1e9 }, { ...env, type: "resize", height: "300" },
    { ...env, type: "error", code: "<b>x</b>" }, { ...env, type: "fetch", url: "https://x" },
    { ...env, type: "request-fullscreen" }, Object.assign(Object.create({ evil: 1 }), env, { type: "ready" }),
  ];
  for (const value of bad) assert.equal(parseCardMessage(value, "a"), null, JSON.stringify(value));
});

test("title parsing and closure rules", () => {
  assert.equal(parseCardTitle('title="Disk usage"'), "Disk usage");
  assert.equal(parseCardTitle("title='x y'"), "x y");
  assert.equal(parseCardTitle("title=unquoted"), "Interactive card");
  assert.equal(parseCardTitle(undefined), "Interactive card");
  assert.equal(Array.from(parseCardTitle(`title="${"é".repeat(200)}"`)).length, 120);

  assert.equal(isFenceClosed(card("x"), false, true), true);
  assert.equal(isFenceClosed(card("x"), false, false), false, "close at streaming EOF is provisional");
  assert.equal(isFenceClosed(card("x"), true, false), true);
  assert.equal(isFenceClosed("```html-card\nx", false, true), false);
  assert.equal(isFenceClosed("````html-card\nx\n```", false, true), false, "shorter close does not close");
  assert.equal(isFenceClosed("~~~html-card\nx\n```", false, true), false);
});

test("byte cap counts UTF-8 bytes", () => {
  assert.equal(utf8ByteLength("é"), 2);
  assert.equal(utf8ByteLength("a".repeat(HTML_CARD_MAX_BYTES)) > HTML_CARD_MAX_BYTES, false);
});

test("styles=\"app\" opt-in parsing (TASK-1981)", () => {
  assert.equal(parseCardStyles('title="x" styles="app"'), "app");
  assert.equal(parseCardStyles("styles='APP'"), "app");
  assert.equal(parseCardStyles("styles=app"), null, "unquoted is ignored like title");
  assert.equal(parseCardStyles('styles="tailwind"'), null);
  assert.equal(parseCardStyles('title="styles=\'app\'"'), null, "inside another attribute value");
  assert.equal(parseCardStyles(undefined), null);
});

test("emoji font: allowed and embedded only for a card that needs it, before the author's styles", () => {
  const options = { body: "AUTHOR", mode: "inert", instance: "i", parentOrigin: "https://dev.example" } as const;
  assert.doesNotMatch(buildCardDocument(options), /data-emoji-font|font-src data:/);
  const doc = buildCardDocument({ ...options, emojiFont: { css: "a{}</style>", fontFamily: 'system-ui, "BawtHub Emoji"' } });
  assert.match(doc, /font-src data:/);
  assert.ok(doc.indexOf("data-emoji-font") > 0 && doc.indexOf("data-emoji-font") < doc.indexOf("AUTHOR"));
  assert.ok(!doc.includes("a{}</style>"), "the CSS can't close its own <style>");
});

test("app styles: data fonts only when opted in; layer order; author last (TASK-1981)", () => {
  const appStyles = {
    css: ".tool-card{border:1px solid red}\n.x::after{content:\"</style><script>bad()</script>\"}",
    background: "rgb(15, 23, 42)",
    color: "rgb(255, 255, 255)",
    fontFamily: "system-ui, sans-serif",
  };
  for (const mode of ["inert", "run"] as const) {
    assert.equal(Object.fromEntries(cardCspDirectives(mode))["font-src"], "'none'");
    const d = Object.fromEntries(cardCspDirectives(mode, { dataFonts: true }));
    assert.equal(d["font-src"], "data:");
    assert.equal(d["connect-src"], "'none'");
    assert.equal(d["script-src"], mode === "run" ? "'unsafe-inline'" : "'none'");

    const plain = buildCardDocument({ body: "AUTHOR", mode, instance: "i", parentOrigin: "https://dev.example" });
    assert.doesNotMatch(plain, /data-card-app-styles|font-src data:|@layer/);

    const doc = buildCardDocument({ body: "AUTHOR", mode, instance: "i", parentOrigin: "https://dev.example", appStyles });
    const at = (needle: string) => doc.indexOf(needle);
    assert.ok(at("font-src data:") > 0 && at("font-src data:") < at("<style"), "CSP first");
    assert.ok(at("@layer bawthub-card-theme{") < at("data-card-app-styles"), "base theme sits under the app");
    assert.ok(at("data-card-app-styles") < at("html{height:auto;overflow:auto}"), "frame fix-up after app CSS");
    assert.ok(at("html{height:auto;overflow:auto}") < at("AUTHOR"), "author styles win");
    assert.ok(doc.includes("background:rgb(15, 23, 42)") && doc.includes("font-family:system-ui, sans-serif"));
    // Trusted CSS still cannot close its own <style>.
    assert.equal((doc.match(/<\/style>/gi) ?? []).length, 3);
    assert.ok(doc.includes('content:"\\3c /style><script>bad()</script>"'), "stays raw text inside the style block");
  }
});

test("app style values that could escape a rule fall back (TASK-1981)", () => {
  assert.equal(escapeStyleText("a</STYLE>b<!--c"), "a\\3c /STYLE>b\\3c !--c");
  const doc = buildCardDocument({
    body: "",
    mode: "inert",
    instance: "i",
    parentOrigin: "https://dev.example",
    appStyles: { css: "", background: "red;}body{display:none", color: "", fontFamily: "x</style>" },
  });
  assert.ok(doc.includes("background:var(--card-bg)"));
  assert.ok(doc.includes("color:var(--card-fg)"));
  assert.ok(doc.includes("font-family:system-ui,sans-serif"));
});

test("hash links scroll inside the frame instead of navigating it (TASK-3603)", async () => {
  const { HASH_LINK_SCRIPT } = await import("./document");
  let handler: ((e: unknown) => void) | null = null;
  const scrolled: string[] = [];
  const target = { scrollIntoView: () => scrolled.push("sec") };
  const doc = {
    baseURI: "https://app.example.test/media/playground?open=pg_x",
    addEventListener: (t: string, h: (e: unknown) => void) => { if (t === "click") handler = h; },
    removeEventListener: () => {},
    getElementById: (id: string) => (id === "sec" ? target : null),
    getElementsByName: () => [],
  };
  new Function("document", "window", "URL", HASH_LINK_SCRIPT)(doc, { scrollTo() {} }, URL);
  const click = (href: string) => {
    let prevented = false;
    const a = { getAttribute: () => href };
    handler!({ button: 0, defaultPrevented: false, target: { closest: () => a }, preventDefault: () => { prevented = true; } });
    return prevented;
  };
  assert.equal(click("#sec"), true);
  assert.equal(click("https://app.example.test/media/playground?open=pg_x#sec"), true);
  assert.equal(click("https://other.example.test/page#sec"), false);
  assert.equal(click("/elsewhere"), false);
  assert.deepEqual(scrolled, ["sec", "sec"]);
});
