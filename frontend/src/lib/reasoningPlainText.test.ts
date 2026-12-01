import assert from "node:assert/strict";
import test from "node:test";
import { reasoningPlainText } from "./reasoningPlainText";

test("strips common prose formatting without making HTML or link nodes", () => {
  assert.equal(reasoningPlainText("## Plan\n\n**bold** and __strong__, *emphasis*, ~~done~~.\n[details](https://example.com) ![diagram](https://example.com/image)"),
    "Plan\nbold and strong, emphasis, done.\ndetails diagram");
});

test("keeps whitespace, list readability, identifiers and literal punctuation", () => {
  const text = "Planning:\n\n    indented prose\n\tTabbed  spaces\n- first\n- second\nfoo_bar_baz, 2 * 3 * 4; ~/work ~/src; x < y > z; <b>tag</b>";
  assert.equal(reasoningPlainText(text), text);
});

test("keeps fenced and inline code content literal while removing code wrappers", () => {
  assert.equal(reasoningPlainText("Before\n```ts\n  const glob = '**/*.ts';\n  const path = '~/work';\n```\nAfter `foo_bar + **literal**`"),
    "Before\n  const glob = '**/*.ts';\n  const path = '~/work';\nAfter foo_bar + **literal**");
  assert.equal(reasoningPlainText("~~~sh\n  echo '**literal**'\n~~~"), "  echo '**literal**'");
});

test("partial streamed emphasis and code fences have useful plain text", () => {
  assert.equal(reasoningPlainText("**Planning"), "Planning");
  assert.equal(reasoningPlainText("Planning**"), "Planning");
  assert.equal(reasoningPlainText("__Planning"), "Planning");
  assert.equal(reasoningPlainText("```ts\n  const n = '**literal**';"), "  const n = '**literal**';");
  assert.equal(reasoningPlainText("Considering `foo_bar"), "Considering foo_bar");
});

test("escaped Markdown punctuation stays literal without the escape slash", () => {
  assert.equal(reasoningPlainText(String.raw`\**literal\** and \[not a link\](x) \# heading`), "**literal** and [not a link](x) # heading");
});

test("removes empty prose rows, including whitespace and stripped formatting-only lines", () => {
  assert.equal(reasoningPlainText("First\n\n\n\nSecond\n \n\t\n\n    indented prose"),
    "First\nSecond\n\n    indented prose");
  assert.equal(reasoningPlainText("First\n\n**\n__\n>\n\nSecond"), "First\nSecond");
  assert.equal(reasoningPlainText("First\r\n \r\n\t\r\n\r\nSecond"), "First\r\nSecond");
});

test("prose paragraphs remain separate lines; single breaks and indented lines stay exact", () => {
  const text = "First line\nsecond line\n\nNext paragraph\n    if (ready) {\n      run();\n\n      done();\n    }\n\tTabbed";
  assert.equal(reasoningPlainText(text), text.replace("second line\n\nNext", "second line\nNext"));
});

test("prose compaction preserves all fenced code blank lines and indentation", () => {
  const code = "  const literal = '**keep**';\n\n \n\n\tfinish();";
  assert.equal(reasoningPlainText(`Before\n\n\n\`\`\`ts\n${code}\n\`\`\`\n\n\nAfter`),
    `Before\n${code}\nAfter`);
  assert.equal(reasoningPlainText(`Before\n\n\n\`\`\`ts\n${code}`), `Before\n${code}`);
});

test("streamed snippet boundaries compact display only, retaining raw input", () => {
  const chunks = ["**Implementing** durable replay checks", "\n\n", "\n \n__\n", "Validating gate-job inputs", "\n\n\n", "Implementing stale-run completion"];
  let raw = "";
  for (const chunk of chunks) {
    raw += chunk;
    const before = raw;
    const display = reasoningPlainText(raw);
    assert.doesNotMatch(display, /\n[ \t]*\n/);
    assert.equal(raw, before);
  }
  assert.equal(raw, chunks.join(""));
  assert.equal(reasoningPlainText(raw), "Implementing durable replay checks\nValidating gate-job inputs\nImplementing stale-run completion");
});

test("screenshot status snippets stay adjacent for every streamed prefix and after completion", () => {
  const raw = "Waiting for source evidence\n\n\n\nWaiting for transport data\n\n**\n>\n\nChecking root GET handling\n \n\t\nChecking host details";
  for (let end = 1; end <= raw.length; end++) {
    assert.doesNotMatch(reasoningPlainText(raw.slice(0, end)), /\n[ \t]*\n/);
  }
  assert.equal(reasoningPlainText(raw), "Waiting for source evidence\nWaiting for transport data\nChecking root GET handling\nChecking host details");
  assert.match(raw, /evidence\n\n\n\nWaiting/);
});

test("indented code keeps internal empty lines and whitespace-only lines including CRLF", () => {
  for (const newline of ["\n", "\r\n"]) {
    const code = ["    if (ready) {", "      run();", "", " \t", "", "\tdone();", "    }"].join(newline);
    assert.equal(reasoningPlainText(`Before${newline}${newline}${code}${newline}${newline}After`),
      `Before${newline}${newline}${code}${newline}${newline}After`);
  }
});

test("unfinished fenced code retains growing internal gaps while prose is compact", () => {
  const prefix = "Status\n\n\n```ts\n";
  const code = "    run();\n\n \n\n    done();";
  for (let end = 1; end <= code.length; end++) {
    assert.equal(reasoningPlainText(prefix + code.slice(0, end)), "Status\n" + code.slice(0, end));
  }
});

test("inline literals and escaped HTML remain literal next to tight prose rows", () => {
  assert.equal(reasoningPlainText("One `**keep**`\n\nTwo <b>tag</b>\n\nThree"),
    "One **keep**\nTwo <b>tag</b>\nThree");
});

test("user text cannot collide with internal protected-code placeholders", () => {
  const text = "0 and `**literal**`";
  assert.equal(reasoningPlainText(text), "0 and **literal**");
});

test("protected snippet followed by a digit restores exactly (no 'undefined')", () => {
  assert.equal(reasoningPlainText("wait ~5 minutes"), "wait ~5 minutes");
  assert.equal(reasoningPlainText("run `a`5 times and `b`12"), "run a5 times and b12");
});
