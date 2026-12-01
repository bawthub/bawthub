import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import AttachmentChip from "./AttachmentChip";

test("non-image attachments render their icon and links", () => {
  const html = renderToStaticMarkup(createElement(AttachmentChip, {
    attachment: {
      assetId: "file-1",
      kind: "file",
      filename: "report.pdf",
      mimeType: "application/pdf",
      sizeBytes: 2048,
      urls: { original: "/uploads/file-1", download: "/uploads/file-1/download" },
    },
  }));

  assert.match(html, /aria-label="Open report\.pdf"/);
  assert.match(html, /<svg[^>]*aria-hidden="true"/);
  assert.match(html, /href="\/uploads\/file-1\/download"/);
});
