import React from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import PersonaChangeDivider, { PERSONA_CHANGE_AUTHOR_ID, personaChangeOf } from "./PersonaChangeDivider";
import type { Message } from "./messageTypes";

const system = { entityType: "system", entityId: PERSONA_CHANGE_AUTHOR_ID } as Message["author"];
const marker = (content: string, over: Partial<Message> = {}) =>
  ({ role: "system", author: system, content, ...over }) as Message;

test("reads the persona a marker switched to, or off", () => {
  assert.equal(personaChangeOf(marker("[Persona change: Chicken]\nOnly cluck.")), "Chicken");
  assert.equal(personaChangeOf(marker("[Persona change: off]\nBack to normal.")), null);
});

test("other messages are not persona changes", () => {
  assert.equal(personaChangeOf(marker("[Persona change: Chicken]", { role: "user" })), undefined);
  assert.equal(personaChangeOf(marker("[Tool Results]\n...")), undefined);
  assert.equal(personaChangeOf(marker("[Persona change: Chicken]", {
    author: { entityType: "user", entityId: "sample" } as Message["author"],
  })), undefined);
});

test("divider names the change, not the instruction text", () => {
  const on = renderToStaticMarkup(<PersonaChangeDivider persona="Chicken" />);
  assert.match(on, /Persona changed to Chicken/);
  assert.match(on, /role="separator"/);
  assert.match(renderToStaticMarkup(<PersonaChangeDivider persona={null} />), /Persona turned off/);
});
