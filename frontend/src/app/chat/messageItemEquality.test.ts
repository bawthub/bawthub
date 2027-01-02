import assert from "node:assert/strict";
import test from "node:test";

import { messageRenderFieldsEqual } from "./messageItemEquality";
import type { Message } from "./useChatStore";

const base: Message = { id: "a1", role: "assistant", content: "hi", timestamp: 1 };

test("same rendered fields compare equal", () => {
  assert.equal(messageRenderFieldsEqual(base, { ...base }), true);
});

test("merge-preserved display fields with unchanged content force a re-render", () => {
  const changes: Partial<Message>[] = [
    { id: "a2" },
    { reasoning: "thinking" },
    { reasoningSegments: [] as unknown as Message["reasoningSegments"] },
    { stopped: true as unknown as Message["stopped"] },
    { noToolsRecorded: true },
    { scheduler: {} as Message["scheduler"] },
    { approvalNotice: {} as Message["approvalNotice"] },
    { quotaSnapshot: {} as Message["quotaSnapshot"] },
    { replyToMessageId: "u1" },
    { uploading: true },
    { responseAudio: {} as Message["responseAudio"] },
  ];
  for (const change of changes) {
    assert.equal(messageRenderFieldsEqual(base, { ...base, ...change }), false, JSON.stringify(change));
  }
});
