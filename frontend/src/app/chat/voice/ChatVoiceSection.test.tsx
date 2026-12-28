import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

let admin = true;
let voice: string | null = null;
mock.module("@/lib/useIsAdmin", { namedExports: { useIsAdmin: () => admin } });
mock.module("../../useBackendServerUrl", { namedExports: { useBackendServerUrl: () => "http://localhost/api" } });
mock.module("../useChatVoiceControls", { namedExports: {
  useClearVoiceOverrides: () => () => {},
  useChatVoiceControls: () => ({
    ttsUp: true, voiceUnavailableReason: null, voicesLoading: false, voicesFailed: false, voiceLoading: false,
    voices: [{ id: "v1", name: "Sample", provider: "pocket", description: null, extras: {} }],
    overrideVoiceId: null, effectiveVoiceId: voice, setOverrideVoiceId: () => {}, speed: null, setSpeed: () => {}, reloadVoices: async () => [],
  }),
} });

const loaded = import("./ChatVoiceSection");

test("a bot with no voice points an admin to TTS settings and anyone else to an admin", async () => {
  const { default: ChatVoiceRow } = await import("./ChatVoiceRow");
  const { VoiceCallProvider } = await import("../../VoiceCallContext");
  voice = null;
  const row = (isAdmin: boolean) => {
    admin = isAdmin;
    const client = new QueryClient();
    try {
      return renderToStaticMarkup(
        <QueryClientProvider client={client}><VoiceCallProvider><ChatVoiceRow selectedBot="test-bot" onOpen={() => {}} /></VoiceCallProvider></QueryClientProvider>,
      );
    } finally { client.clear(); }
  };
  assert.match(row(true), /title="No voice set\. Choose a default in TTS settings\."/);
  assert.match(row(true), />Set a default in TTS settings</);
  assert.match(row(false), /title="Ask an admin to set a voice for this bot\."/);
  assert.match(row(false), />Ask an admin to set a voice for this bot\.</);
  assert.doesNotMatch(row(false), /TTS settings/);
});

test("the voice menu offers Add voice only to an admin, with or without a voice", async () => {
  const { ChatVoiceColumn } = await loaded;
  const menu = (isAdmin: boolean, effective: string | null) => {
    admin = isAdmin;
    voice = effective;
    const client = new QueryClient();
    try {
      return renderToStaticMarkup(
        <QueryClientProvider client={client}><MemoryRouter><ChatVoiceColumn selectedBot="test-bot" /></MemoryRouter></QueryClientProvider>,
      );
    } finally { client.clear(); }
  };
  for (const effective of ["v1", null]) {
    assert.match(menu(true, effective), />Add voice</);
    assert.doesNotMatch(menu(false, effective), />Add voice</);
  }
  // Everything else a person can do with a voice stays.
  assert.match(menu(false, "v1"), /aria-label="Speak responses"/);
  assert.match(menu(false, "v1"), /aria-label="Star Sample"/);
});
