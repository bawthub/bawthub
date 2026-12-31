import assert from "node:assert/strict";
import test from "node:test";
import { neededClasses, rulesFor, styleRule } from "./usedRules";

const style = (selectorText: string) => ({ selectorText, cssText: `${selectorText} { color: red; }` });
const group = (open: string, ...cssRules: object[]) => ({ cssRules, cssText: `${open} { … }` });
const pick = (html: string, ...rules: object[]) => rulesFor(rules.map((rule) => styleRule(rule as CSSRule)), html);

test("a rule needs the class its selector opens with, or any it names elsewhere", () => {
  assert.deepEqual(neededClasses(".hover\\:bg-white\\/10:hover"), [["hover:bg-white/10"]]);
  assert.deepEqual(neededClasses(".group-hover\\:x:is(:where(.group):hover *), .\\32 xl"), [["group-hover:x"], ["2xl"]]);
  assert.deepEqual(neededClasses(":is(.a, .b) p"), [["a", "b"]]);
  assert.deepEqual(neededClasses(":where(.space-y-1 > :not(:last-child))"), null);
  assert.equal(neededClasses("html, .a"), null);
  assert.equal(neededClasses("p:not(.a)"), null);
});

test("only rules the page can match are kept, in order, with their groups", () => {
  const css = pick('<p class="flex sm:p-4">', style(".flex"), style(".grid"), style("body"),
    group("@media (min-width: 640px)", style(".sm\\:p-4"), style(".sm\\:p-8")), group("@media print", style(".grid")),
    group("@layer components", style(".grid")));
  assert.equal(css, [".flex { color: red; }", "body { color: red; }", "@media (min-width: 640px) {.sm\\:p-4 { color: red; }}", "@layer components {}"].join("\n"));
});

test("classes are found in frames, scripts, unquoted attributes and built names", () => {
  const kept = (html: string, selector: string) => pick(html, style(selector)) !== "";
  assert.ok(kept('<iframe srcdoc="<i class=&quot;[&amp;amp;&gt;svg]:size-4&quot;>">', ".\\[\\&\\>svg\\]\\:size-4"));
  assert.ok(kept("<script>el.classList.add('is-open')</script>", ".is-open"));
  assert.ok(kept("<p class=flex>x</p>", ".flex"));
  assert.ok(kept("<script>el.className = `bg-${color}-500`</script>", ".bg-red-500"));
  assert.ok(kept(`<p class="before:content-['x']">`, ".before\\:content-\\[\\'x\\'\\]::before"));
  assert.ok(!kept('<p class="flexible">', ".flex"));
});
