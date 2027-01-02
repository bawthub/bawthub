/**
 * What a call's socket (/v1/realtime) carries, both ways. The server side is
 * bawthub/openai_realtime_api_events.py; tests/test_voice_wire_contract.py
 * fails when a name or field here and there differ.
 */

export type ConversationPhase =
  | "listening"
  | "captured"
  /** The finished utterance waits on screen before it is sent. */
  | "review"
  | "waiting_llm"
  | "streaming_text"
  | "speaking_tts";

/** The bot reads out its whole reply; it says a short version of it; or OpenAI's live voice does. */
export type Speaker = "bot" | "narrator" | "openai";

export interface VoiceSessionConfig {
  voice?: string | null;
  voice_name?: string | null;
  /** Older voice servers refuse a session without it; today's ignores it. */
  allow_recording: boolean;
  user_id?: string | null;
  bot_id?: string | null;
  session_id?: string | null;
  paused?: boolean | null;
  review_seconds?: number | null;
  send_keyword?: string | null;
  /** The bot's own speech speed; null follows its voice's. */
  bot_speed?: number | null;
  quiet_check_seconds?: number | null;
  voice_filter?: boolean | null;
  tts_mode?: boolean | null;
  include_summaries?: boolean | null;
  animations?: Array<{ name: string; description?: string | null }> | null;
  avatar_visible?: boolean | null;
  /** Set when a dropped call reconnects, with the words not sent yet and the last reply the page knows of.
   *  `heard_words` of that reply were heard; null if it was cut off, so its rest stays unsaid. */
  resumed?: { unsent_text?: string; last_response?: string | null; heard_words?: number | null } | null;
  /** Who speaks on this call, whatever the bot's own setting; unset follows that.
   *  Answered by `bawthub.speaker`. Sent again on a reconnect. */
  speaker?: Speaker | null;
}

/** Server to caller. */
export type ServerVoiceEvent =
  | { type: "error"; error: { type: string; code?: string | null; message: string; param?: string | null; details?: unknown } }
  | { type: "session.updated"; session: VoiceSessionConfig; audio_format: "opus" | "pcm16" }
  | { type: "bawthub.call_resumed"; last_response: string | null; words_sent: boolean }
  /** Who speaks from the next line on; `error`: why what was asked for can't be. */
  | { type: "bawthub.speaker"; speaker: Speaker; error: string }
  | { type: "response.created"; event_id: string; response: { object: "realtime.response"; status: string; voice: string } }
  | { type: "response.text.delta"; delta: string; at: number | null; end: number | null; spaced: boolean; line_id: string; tells: string; began: number | null }
  | { type: "response.audio.delta"; delta: string }
  | { type: "response.audio.done" }
  | { type: "conversation.item.input_audio_transcription.delta"; delta: string; start_time: number; item_id: string; spaced: boolean }
  | { type: "conversation.item.input_audio_transcription.completed"; item_ids: string[]; unsaved_text: string }
  | { type: "bawthub.interrupted_by_vad" }
  | { type: "bawthub.voice_notice"; text: string; refused: boolean; unsent_text: string; failed: boolean }
  | { type: "bawthub.conversation_state"; state: ConversationPhase; user_message_id: string }
  | { type: "bawthub.pending_submit"; text: string; seconds: number; keyword: string | null }
  | { type: "bawthub.utterance_dropped"; text: string }
  | { type: "bawthub.utterance_discarded" }
  | { type: "bawthub.words_waiting"; text: string }
  | { type: "bawthub.transcription_partial"; text: string }
  | { type: "bawthub.attachments_claimed"; keys: string[] }
  | { type: "bawthub.attachments_sent"; keys: string[]; unsent: string[]; rejected: string[]; user_message_id: string; text: string }
  /** What became of a `bawthub.text_prompt`. `refused`: it never got in. `unsure`: it went out and nothing said which. */
  | { type: "bawthub.prompt_settled"; prompt_id: string; outcome: "admitted" | "refused" | "unsure"; text: string }
  | { type: "bawthub.call_switch_prepare"; switch_id: string; bot_id: string }
  | { type: "bawthub.call_switched"; switch_id: string; bot_id: string }
  | { type: "bawthub.call_switch_refused"; bot_id: string; reason: string };

/** Caller to server. */
export type ClientVoiceEvent =
  | { type: "session.update"; session: VoiceSessionConfig }
  | { type: "input_audio_buffer.append"; audio: string }
  | { type: "bawthub.text_prompt"; text: string; attachments?: boolean | string[]; prompt_id?: string }
  | { type: "bawthub.attachment"; key: string; status: "uploading" | "ready" | "failed" | "removed"; attachment_id?: string | null; part?: unknown }
  | { type: "bawthub.force_response" }
  | { type: "bawthub.cancel_pending" }
  | { type: "bawthub.start_over" }
  | { type: "bawthub.interrupt" }
  | { type: "bawthub.call_switch_request"; bot_id: string }
  | { type: "bawthub.call_switch_ready"; switch_id: string; voice?: string | null; bot_speed?: number | null; session_id?: string | null };
