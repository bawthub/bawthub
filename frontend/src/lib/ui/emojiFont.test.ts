import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { EMOJI_FONT, emojiForm, hasEmoji } from "./emojiFont";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("a page's source shows emoji written out or escaped, not digits, © or plain symbols", () => {
  for (const yes of ["<b>🌚</b>", "I ❤️ it", "&#x1F31A;", "&#127770;", '"\\u{1F31A}"', '"\\uD83C\\uDF1A"']) assert.equal(hasEmoji(yes), true, yes);
  for (const no of ["1 # * © ™ ✓ ❤ → é", "&#169;", "<p>plain</p>"]) assert.equal(hasEmoji(no), false, no);
});

test("a lone symbol becomes its emoji form; sequences stay as they are", () => {
  assert.equal(emojiForm("♖"), "♖\uFE0F");
  assert.equal(emojiForm("❤️"), "❤️");
  assert.equal(emojiForm("👩‍💻"), "👩‍💻");
});

test("every font the stacks name has a face, and Safari's stack starts with the line-height one", () => {
  const faces = read("../../app/emojiFont.css");
  const css = read("../../app/globals.css");
  for (const [, name] of css.matchAll(/"(BawtHub [^"]+)"/g)) assert.ok(faces.includes(`font-family: "${name}"`), name);
  const safari = css.slice(css.indexOf("@supports (font: -apple-system-body)"));
  assert.match(safari, /--font-ui: "BawtHub Line", "BawtHub Symbols", "BawtHub Emoji Safari", system-ui/);
  assert.match(safari, /--font-mono: "BawtHub Line Mono", "BawtHub Symbols", "BawtHub Emoji Safari"/);
  assert.doesNotMatch(faces, /https?:/);
});

test("a lone emoji never falls to the page's fonts, where Safari draws 1️⃣ and ▶️ its own way", () => {
  assert.doesNotMatch(EMOJI_FONT, /var\(|system-ui|Safari/);
  const face = read("../../app/emojiFont.css").match(/font-family: "BawtHub Emoji";[^}]*unicode-range: ([^;]+);/)![1];
  for (const range of ["U+30-39", "U+25B6", "U+2194-2199"]) assert.ok(face.split(", ").includes(range), range);
});
