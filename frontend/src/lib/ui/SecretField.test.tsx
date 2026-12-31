import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Input } from "./Input";
import { SecretField } from "./SecretField";

test("a secret field shows dots and tells password managers to leave it alone", () => {
  for (const html of [renderToStaticMarkup(<SecretField id="key" className="mine" />), renderToStaticMarkup(<Input secret type="url" name="app_password" className="mine" />)]) {
    assert.match(html, /type="text"/);
    assert.match(html, /-webkit-text-security:disc/);
    assert.match(html, /mine/);
    for (const mark of ['name="findanything"', "data-secret-field", "data-bwignore", "data-1p-ignore", "data-lpignore", 'data-form-type="other"', 'spellCheck="false"']) assert.ok(html.toLowerCase().includes(mark.toLowerCase()), mark);
  }
});

test("only an account password is a password field; keys use SecretField", () => {
  const src = join(import.meta.dirname, "../..");
  const wrong = readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".tsx") && !file.endsWith(".test.tsx") && !file.endsWith("SecretField.tsx") && !file.startsWith(join("app", "auth")))
    .filter((file) => {
      const text = readFileSync(join(src, file), "utf8");
      return /type=("password"|\{[^}\n]*"password")/.test(text) && !text.includes('"current-password"');
    });
  assert.deepEqual(wrong, [], "use SecretField, or Input with `secret`, for a key, token or client secret");
});
