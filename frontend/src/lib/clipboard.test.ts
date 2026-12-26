import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { Window } from "happy-dom";
import { copyToClipboard, copyToClipboardDeferred } from "./clipboard";

const saved = { document: Object.getOwnPropertyDescriptor(globalThis, "document"), navigator: Object.getOwnPropertyDescriptor(globalThis, "navigator") };

/** A page whose navigator has `clipboard`, or none at all, as over plain HTTP. */
function page(execCommand: () => boolean, clipboard?: object) {
  const document = new Window().document as unknown as Document;
  document.body.innerHTML = "<button>Copy</button>";
  const copied: string[] = [];
  document.execCommand = () => {
    copied.push(document.querySelector("textarea")!.value);
    return execCommand();
  };
  Object.defineProperty(globalThis, "document", { configurable: true, value: document });
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard } });
  const button = document.querySelector("button")!;
  button.focus();
  return { document, copied, button };
}

afterEach(() => {
  for (const key of ["document", "navigator"] as const) {
    const descriptor = saved[key];
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

test("over plain HTTP the text is still copied, and focus and the page are put back", async () => {
  const { document, copied, button } = page(() => true);
  assert.equal(await copyToClipboard("hello"), true);
  assert.ok(copied.join() === "hello");
  assert.ok(document.querySelector("textarea") === null);
  assert.ok(document.activeElement === button);
});

test("a copy the browser refuses reports failure", async () => {
  page(() => false);
  assert.equal(await copyToClipboard("hello"), false);
  page(() => { throw new Error("denied"); }, { writeText: () => Promise.reject(new Error("denied")) });
  assert.equal(await copyToClipboard("hello"), false);
});

test("text still being fetched is copied over plain HTTP", async () => {
  const { copied } = page(() => true);
  assert.equal(await copyToClipboardDeferred(Promise.resolve("later")), true);
  assert.ok(copied.join() === "later");
});
