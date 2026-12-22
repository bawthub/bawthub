"use client";

import { useEffect } from "react";
import { useBotBySlug } from "@/lib/useBots";
import { useChatVoiceControls } from "@/app/chat/useChatVoiceControls";
import { botVoice } from "@/app/chat/voice/botVoice";
import { pickerVoiceId } from "@/lib/voiceCatalog/addableVoices";
import type { AddedVoice } from "@/app/chat/voice/useAddVoice";

export type SwitchBotVoice = (added: AddedVoice) => Promise<void>;

/**
 * TASK-3711: the Voices page's "Use with" bot. Mounted only while a bot is
 * picked, it hands the page the same switch the chat voice menu makes (that
 * bot's chat voice), so "Add & use" on the page means what it does there.
 */
export default function PageBotUse({ slug, onReady }: { slug: string; onReady: (use: SwitchBotVoice | null) => void }) {
  const { bot, isLoading } = useBotBySlug(slug);
  const { voice } = botVoice(bot);
  const { reloadVoices, setOverrideVoiceId } = useChatVoiceControls(slug, voice, isLoading);
  useEffect(() => {
    onReady(async (added) => {
      const id = pickerVoiceId(await reloadVoices(), added);
      if (!id) throw new Error("Added, but the voice list doesn't offer it yet (is its provider up?)");
      setOverrideVoiceId(id);
    });
    return () => onReady(null);
  }, [onReady, reloadVoices, setOverrideVoiceId]);
  return null;
}
