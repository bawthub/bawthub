import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import type { TaskImageEdit } from "@/app/tasks/taskImageEdit";
import type { ImageLabels } from "@/lib/taskImageLabels";

// TASK-2494. Layout is browser-verified on the preview; Node exercises grouping and the viewer.
const browser = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: browser },
  document: { configurable: true, value: browser.document },
  HTMLElement: { configurable: true, value: browser.HTMLElement },
  Node: { configurable: true, value: browser.Node },
  Event: { configurable: true, value: browser.Event },
  KeyboardEvent: { configurable: true, value: browser.KeyboardEvent },
  Image: { configurable: true, value: browser.Image },
  requestAnimationFrame: { configurable: true, value: (cb: () => void) => setTimeout(cb, 0) },
  cancelAnimationFrame: { configurable: true, value: (id: number) => clearTimeout(id) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
(browser as unknown as { matchMedia: unknown }).matchMedia = () => ({
  matches: true, addEventListener() {}, removeEventListener() {},
});

const url = (n: number) => `/api/chat/uploads/ma_${String(n).padStart(3, "0")}`;

async function mount(imageUrls: string[], imageLabels: ImageLabels, editable = true, save: () => boolean | Promise<boolean> = () => true) {
  const { default: TaskAttachments } = await import("./TaskAttachments");
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const edits: TaskImageEdit[] = [];
  const render = (urls = imageUrls, labels = imageLabels) => act(async () => root.render(
    <TaskAttachments taskId="t1" imageUrls={urls} imageLabels={labels} editable={editable} onEdit={(e) => { edits.push(e); return save(); }} />,
  ));
  await render();
  const cleanup = async () => { await act(async () => root.unmount()); host.remove(); };
  return { host, edits, render, cleanup };
}

const groupHeaders = (host: HTMLElement) =>
  [...host.querySelectorAll("button[aria-expanded]")].map((b) => [b.textContent?.replace(/\s+/g, " ").trim(), b.getAttribute("aria-expanded")]);
const dialog = () => document.body.querySelector('[role="dialog"]') as HTMLElement | null;
const originalLink = () => dialog()?.querySelector<HTMLAnchorElement>('a[target="_blank"]');
const press = (key: string, target: EventTarget = window) =>
  act(async () => { target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })); });

test("64 legacy images collapse to one Unsorted row; roles split into labelled groups", async () => {
  const urls = Array.from({ length: 64 }, (_, i) => url(i));
  const legacy = await mount(urls, {});
  assert.deepEqual(groupHeaders(legacy.host), [["Unsorted 64 Older attachments with no recorded purpose", "false"]]);
  assert.equal(legacy.host.querySelectorAll("li").length, 0, "no thumbnail wall");
  await legacy.cleanup();

  const labels: ImageLabels = { [url(0)]: { role: "requirement" }, [url(1)]: { role: "result", caption: "Phone, dev" }, [url(2)]: { role: "history" } };
  const mixed = await mount(urls.slice(0, 5), labels);
  assert.deepEqual(groupHeaders(mixed.host).map(([t, open]) => [t?.split(" ")[0], open]), [
    ["Requirements", "true"], ["Current", "true"], ["Unsorted", "false"], ["History", "false"],
  ]);
  assert.match(mixed.host.textContent ?? "", /Phone, dev/);
  await mixed.cleanup();
});

test("the viewer browses within the group with arrows, keys and a position count", async () => {
  const urls = [url(1), url(2), url(3), url(4)];
  const labels: ImageLabels = Object.fromEntries(urls.slice(0, 3).map((u) => [u, { role: "result" as const }]));
  const view = await mount(urls, labels, false);
  const thumbs = [...view.host.querySelectorAll("li button")] as HTMLButtonElement[];
  assert.equal(thumbs.length, 3);
  await act(async () => { thumbs[1].click(); });
  const img = () => dialog()?.querySelector("img")?.getAttribute("src");
  assert.equal(img(), url(2));
  assert.match(dialog()?.textContent ?? "", /Current result\s*2 \/ 3/);
  assert.equal(originalLink()?.textContent?.trim(), "View original");
  assert.equal(originalLink()?.getAttribute("href"), url(2));
  assert.equal(originalLink()?.rel, "noopener noreferrer");
  await act(async () => { (dialog()!.querySelector('button[aria-label="Next image"]') as HTMLButtonElement).click(); });
  assert.equal(img(), url(3));
  assert.equal(originalLink()?.getAttribute("href"), url(3));
  await press("ArrowRight");
  assert.equal(img(), url(1), "wraps within the group, never into Unsorted");
  await press("ArrowLeft");
  assert.equal(img(), url(3));
  assert.ok(view.host.querySelector('[aria-label^="Edit attachment"]') === null);
  assert.ok(view.host.querySelector('input[type="file"]') === null);
  assert.ok(dialog()!.querySelector('form, input, select, [role="radiogroup"]') === null);
  assert.deepEqual(view.edits, []);
  await view.cleanup();
});

test("shared viewer prefers the full-size image and supports a composer object URL", async () => {
  const { default: ImageLightbox } = await import("@/app/chat/ImageLightbox");
  const { createRoot } = await import("react-dom/client");
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const close = () => {};
  try {
    await act(async () => root.render(
      <ImageLightbox slides={[{ src: "/image/preview", original: "/image/full", alt: "Image" }]} onClose={close} />,
    ));
    assert.equal(originalLink()?.getAttribute("href"), "/image/full");
    const blob = "blob:http://localhost/synthetic-image";
    await act(async () => root.render(<ImageLightbox url={blob} onClose={close} />));
    assert.equal(originalLink()?.getAttribute("href"), blob);
    await act(async () => root.render(<ImageLightbox url="data:image/png;base64,AA==" onClose={close} />));
    assert.ok(!originalLink(), "a data URL cannot be opened in a new tab");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

test("an opened chat picture swaps to the full-size one; a slide of unknown size waits for zoom (TASK-5127)", async (t) => {
  const { default: ImageLightbox } = await import("@/app/chat/ImageLightbox");
  const { createRoot } = await import("react-dom/client");
  Object.defineProperty(browser.HTMLImageElement.prototype, "decode", { configurable: true, value: async () => {} });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  t.after(async () => { await act(async () => root.unmount()); host.remove(); });
  const urls = { thumb: "/a/thumb", preview: "/a/preview", original: "/a", full: "/a/full" };
  const image = { assetId: "a", kind: "image" as const, mimeType: "image/webp", urls };
  const shown = () => dialog()?.querySelector("img")?.getAttribute("src");
  await act(async () => root.render(<ImageLightbox attachments={[image]} onClose={() => {}} />));
  assert.equal(shown(), "/a/preview");
  assert.equal(originalLink()?.getAttribute("href"), "/a/full");
  await act(async () => root.render(<ImageLightbox attachments={[{ ...image, width: 723, height: 1568 }]} onClose={() => {}} />));
  assert.equal(shown(), "/a/full");
  assert.equal(dialog()?.querySelector("img")?.getAttribute("width"), "723", "the same box as before the swap");
});

const click = (button: HTMLButtonElement | undefined | null) => act(async () => { assert.ok(button); button.click(); });
const editorButton = (host: HTMLElement, i = 0) => host.querySelectorAll<HTMLButtonElement>('li button[aria-label^="Edit attachment"]')[i];
const action = (name: string) => [...dialog()!.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === name);
const category = () => dialog()!.querySelector('select') as HTMLSelectElement;
const caption = () => dialog()!.querySelector('input') as HTMLInputElement;
const choose = (value: string) => act(async () => {
  category().value = value;
  category().dispatchEvent(new Event('change', { bubbles: true }));
});
const typeCaption = (value: string) => act(async () => {
  const input = caption();
  Object.getOwnPropertyDescriptor(browser.HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});

const pair = [url(1), url(2)];
const resultPair: ImageLabels = { [url(1)]: { role: 'result', caption: 'First caption' }, [url(2)]: { role: 'result', caption: 'Second caption' } };

test('the owner viewer displays captions and navigation without any write controls or effects', async () => {
  const view = await mount(pair, resultPair);
  try {
    await click(view.host.querySelector<HTMLButtonElement>('li button[aria-label^="Open"]'));
    assert.equal(dialog()?.querySelector('p')?.textContent, 'First caption');
    assert.ok(dialog()?.querySelector('form, select, input, [role="radiogroup"]') === null);
    assert.deepEqual([...dialog()!.querySelectorAll('button')].map(b => b.getAttribute('aria-label')), ['Close image viewer', 'Previous image', 'Next image']);
    await press('ArrowRight');
    assert.equal(dialog()?.querySelector('p')?.textContent, 'Second caption');
    await press('Escape');
    assert.ok(dialog() === null);
    assert.deepEqual(view.edits, []);
  } finally { await view.cleanup(); }
});

test('a category change writes only the selected attachment on Save and opens the destination', async () => {
  const view = await mount(pair, resultPair);
  try {
    await click(editorButton(view.host));
    assert.equal(category().labels?.[0].textContent?.trim().startsWith('Category'), true);
    assert.equal(action('Save')?.disabled, true);
    await choose('history');
    assert.deepEqual(view.edits, [], 'selecting a category is only a draft');
    await click(action('Save'));
    assert.deepEqual(view.edits, [{ labels: { [url(1)]: { role: 'history' } } }]);
    assert.ok(dialog() === null);
    await view.render(pair, { ...resultPair, [url(1)]: { ...resultPair[url(1)], role: 'history' } });
    assert.equal(view.host.querySelector('section[aria-label="Current result images"] li img')?.getAttribute('src'), url(2));
    assert.equal(view.host.querySelector('section[aria-label="History images"] li img')?.getAttribute('src'), url(1));
    await click(editorButton(view.host, 1));
    await choose('unsorted');
    await click(action('Save'));
    assert.deepEqual(view.edits.at(-1), { labels: { [url(1)]: { role: null } } });
  } finally { await view.cleanup(); }
});

test('caption edits do not send an untouched category; Cancel and Escape discard drafts', async () => {
  const view = await mount(pair, resultPair);
  try {
    const trigger = editorButton(view.host, 1);
    await act(async () => { trigger.focus(); trigger.click(); });
    await typeCaption('not saved');
    await click(action('Cancel'));
    assert.ok(dialog() === null);
    assert.ok(document.activeElement === trigger);
    await click(trigger);
    await choose('history');
    await press('Escape');
    assert.ok(dialog() === null);
    assert.deepEqual(view.edits, []);

    await click(trigger);
    await typeCaption('  Updated caption  ');
    await view.render(pair, { ...resultPair, [url(2)]: { ...resultPair[url(2)], role: 'requirement' } });
    assert.equal(category().value, 'requirement');
    await click(action('Save'));
    assert.deepEqual(view.edits, [{ labels: { [url(2)]: { caption: 'Updated caption' } } }]);
  } finally { await view.cleanup(); }
});

test('removal needs confirmation and only removes the chosen task attachment', async () => {
  const view = await mount(pair, resultPair);
  try {
    await click(editorButton(view.host, 1));
    await click(action('Remove…'));
    assert.equal(dialog()?.getAttribute('aria-label'), 'Remove attachment');
    assert.deepEqual(view.edits, []);
    await click(action('Back'));
    assert.equal(dialog()?.getAttribute('aria-label'), 'Edit attachment');
    await click(action('Remove…'));
    await click(action('Remove from task'));
    assert.deepEqual(view.edits, [{ remove: [url(2)] }]);
    assert.ok(dialog() === null);
  } finally { await view.cleanup(); }
});

test('a rejected save keeps the selected attachment and draft available for retry', async () => {
  let finish!: (ok: boolean) => void;
  const pending = new Promise<boolean>(resolve => { finish = resolve; });
  const view = await mount(pair, resultPair, true, () => pending);
  try {
    await click(editorButton(view.host));
    await choose('history');
    await click(action('Save'));
    assert.equal(action('Saving…')?.disabled, true);
    await press('Escape');
    assert.ok(dialog());
    await act(async () => { finish(false); });
    assert.match(dialog()?.querySelector('[role="alert"]')?.textContent ?? '', /Couldn't save/);
    assert.equal(category().value, 'history');
    assert.equal(action('Save')?.disabled, false);
    assert.equal(view.host.querySelectorAll('li img').length, 2);
  } finally { await view.cleanup(); }
});

test("a horizontal swipe steps through the group; a vertical drag does not", async () => {
  const urls = [url(1), url(2), url(3)];
  const view = await mount(urls, Object.fromEntries(urls.map((u) => [u, { role: "requirement" as const }])), false);
  await act(async () => { ((view.host.querySelectorAll("li button")[0]) as HTMLButtonElement).click(); });
  const touch = (type: string, x: number, y: number) => act(async () => {
    const event = new Event(type, { bubbles: true }) as Event & Record<string, unknown>;
    const point = [{ clientX: x, clientY: y }];
    Object.assign(event, type === "touchstart" ? { touches: point, changedTouches: point } : { touches: [], changedTouches: point });
    dialog()!.dispatchEvent(event);
  });
  const img = () => dialog()?.querySelector("img")?.getAttribute("src");
  await touch("touchstart", 300, 400); await touch("touchend", 180, 410);
  assert.equal(img(), url(2), "swipe left shows the next image");
  await touch("touchstart", 100, 400); await touch("touchend", 220, 395);
  assert.equal(img(), url(1), "swipe right shows the previous image");
  await touch("touchstart", 200, 200); await touch("touchend", 260, 420);
  assert.equal(img(), url(1), "a mostly vertical drag is not a swipe");
  await view.cleanup();
});
