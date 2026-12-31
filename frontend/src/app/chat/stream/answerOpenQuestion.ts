import type { MessageAuthor } from "../messageAuthor";
import { parseQuestions } from "../questionSchema";
import { answerBySpeech } from "../submitQuestionAnswer";
import { useChatStore } from "../useChatStore";
import type { ChatStreamContextValue } from "./streamTypes";

/** TASK-3251: whether these words answered the bot's open question form. Only
 *  with exactly one open form, so they can only answer the one on screen, and
 *  only short words. */
export async function answerOpenQuestion(botId: string, userId: string, text: string,
  chatStream: ChatStreamContextValue, viewerAuthor: MessageAuthor | null): Promise<boolean> {
  const store = useChatStore.getState();
  const bucket = store.pendingQuestionsByBot[botId];
  const open = bucket ? Object.keys(bucket) : [];
  if (open.length !== 1 || text.length > 200) return false;
  try {
    const hit = await answerBySpeech({ botId, userId: userId ?? null, questionId: open[0], text, chatStream, viewerAuthor });
    if (!hit) return false;
    if (hit.label === null) return true; // a tap answered it first; that answer stands
    const row = bucket[hit.questionId];
    const questions = parseQuestions(row?.arguments);
    const responses = [{ question_id: questions[0]?.header || questions[0]?.question || "", selected: [hit.label] }];
    store.clearPendingQuestion(botId, { toolUseId: hit.questionId });
    store.setResolvedQuestion(botId, {
      toolUseId: hit.questionId, turnId: row?.turnId ?? null, status: "answered",
      arguments: row?.arguments ?? null, answer: hit.answer, answerJson: responses,
    });
    return true;
  } catch {
    // The form stays open; send the words as a normal message instead.
    return false;
  }
}
