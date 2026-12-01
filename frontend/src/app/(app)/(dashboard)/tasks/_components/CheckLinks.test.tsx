import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Window } from "happy-dom";
import { CheckLinksBlock } from "./CheckLinks";
import TaskAttachments from "./TaskAttachments";
import { MemoryRouter } from "react-router-dom";

const links = [{ label: "Chat", path: "/chat/byte", steps: ["Focus the composer"] }];
const images = ["/api/chat/uploads/synthetic-phone", "/api/chat/uploads/synthetic-desktop"];

function section(raw: unknown, editable = false) {
  const html = renderToStaticMarkup(
    <MemoryRouter><CheckLinksBlock raw={raw}>
      <TaskAttachments taskId="synthetic-task" imageUrls={images} editable={editable} onEdit={() => true} />
    </CheckLinksBlock></MemoryRouter>,
  );
  const window = new Window();
  window.document.body.innerHTML = html;
  return { window, document: window.document };
}

test("all task images render once inside Where to look, after its links and checks", () => {
  const { window, document } = section(links);
  try {
    const block = document.querySelector("section[aria-labelledby='check-links-heading']");
    assert.ok(block);
    assert.equal(block.querySelector("h4")?.textContent?.trim(), "Where to look");
    const thumbnails = Array.from(block.querySelectorAll("img"));
    assert.deepEqual(thumbnails.map(image => image.getAttribute("src")), images);
    assert.equal(document.querySelectorAll("img").length, 2);
    assert.match(block.querySelector("ol")?.textContent ?? "", /Focus the composer/);
    assert.ok(block.innerHTML.indexOf("/chat/byte") < block.innerHTML.indexOf(images[0]));
    for (const [index, image] of thumbnails.entries()) {
      const button = image.closest("button");
      assert.equal(button?.getAttribute("aria-label"), `Open unsorted image ${index + 1} of ${images.length}`);
      assert.match(button?.className ?? "", /focus-visible:outline/);
    }
    assert.equal(block.querySelectorAll("button[aria-label^='Remove attachment']").length, 0);
  } finally {
    window.close();
  }
});

test("images are still reachable without valid check links", () => {
  for (const raw of [null, [], [{ label: "Bad", path: "//external.example" }]]) {
    const { window, document } = section(raw);
    try {
      assert.equal(document.querySelectorAll("section img").length, 2);
      assert.ok(document.querySelector("section ol") === null);
    } finally {
      window.close();
    }
  }
});

test("the gallery keeps separate browse and edit actions when editable", () => {
  const { window, document } = section(links, true);
  try {
    assert.equal(document.querySelectorAll("input[type='file']").length, 1);
    assert.equal(document.querySelectorAll("button[aria-label^='Open unsorted image']").length, 2);
    assert.equal(document.querySelectorAll("button[aria-label^='Edit attachment']").length, 2);
    assert.equal(document.querySelectorAll("button[aria-label^='Remove']").length, 0);
  } finally {
    window.close();
  }
});

test("no images or links leaves no empty verification section", () => {
  assert.equal(renderToStaticMarkup(<CheckLinksBlock raw={null} />), "");
  assert.equal(renderToStaticMarkup(<CheckLinksBlock raw={[]} >{null}</CheckLinksBlock>), "");
  const html = renderToStaticMarkup(<MemoryRouter><CheckLinksBlock raw={links} /></MemoryRouter>);
  assert.match(html, /Where to look/);
  assert.doesNotMatch(html, /<img|Attachments|border-t/);
});

test("Where to look taps navigate in the existing app instead of forcing a fresh startup", () => {
  const { window, document } = section(links);
  try {
    const link = document.querySelector("section a");
    assert.equal(link?.getAttribute("href"), "/chat/byte");
    assert.equal(link?.getAttribute("target"), null);
    assert.doesNotMatch(link?.textContent ?? "", /new tab/i);
  } finally { window.close(); }
});
