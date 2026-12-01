"use client";

import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, RotateCcw } from "lucide-react";
import { RichMarkdown } from "@/lib/MarkdownRenderer";
import { emojiizeText, sanitizeMessageContent } from "@/lib/chatUtils";
import { asBotSlug } from "@/lib/botSlug";
import { useNavigateToBot } from "@/app/useNavigateToBot";
import { useAppStore } from "@/app/useAppStore";
import { useRelayParty } from "../notifications/InterBotRelay";
import { useLiveRefresh } from "../notifications/liveRefresh";
import { BotChip } from "./BotChip";
import { useChatPaneBot } from "./chatPaneBot";
import { fetchInterBotReply, interBotReplyCaption, resolveInterBotSendReceipt, shouldShowInterBotReply, type InterBotSendReceipt } from "./interBotReply";
import type { ToolActivityCall } from "./activity/agentActivity";
import type { InterBotDeliveryEvent } from "./unifiedEventTypes";

const ACTION = "inline-flex min-h-11 items-center gap-1.5 rounded-md px-3 text-caption font-medium text-sky-200 hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-sky-300";

/** Show a verified answer only when the persisted waited tool call returned it.
 * Async receipts never grow a retroactive reply inside the sender's tool card. */
export default function InterBotReply({ call }: { call: ToolActivityCall }) {
  const userId = useAppStore((state) => state.selectedUser);
  // The tool record's owner is this pane's bot (split panes differ from the
  // global selection); same read scope as ToolResultDisclosure's full output.
  const ownerBotId = useChatPaneBot();
  const receipt = useQuery({
    queryKey: ["inter-bot-send-receipt", call.key, ownerBotId, userId],
    queryFn: ({ signal }) => resolveInterBotSendReceipt(call, ownerBotId!, userId!, signal),
    enabled: !!userId && !!ownerBotId,
    staleTime: Infinity,
  });
  if (receipt.isError) return <p className="px-3 py-2 text-caption text-white/65">Couldn’t read this send receipt.</p>;
  if (!receipt.data || !shouldShowInterBotReply(receipt.data)) return null;
  return <VerifiedInterBotReply receipt={receipt.data} userId={userId} />;
}

function VerifiedInterBotReply({ receipt, userId }: { receipt: InterBotSendReceipt; userId: string | null }) {
  const party = useRelayParty(receipt.targetBotId);
  const navigateToBot = useNavigateToBot();
  const queryClient = useQueryClient();
  const queryKey = ["inter-bot-answer", receipt.deliveryId, receipt.senderBotId, userId];
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => fetchInterBotReply(receipt, userId!, signal),
    enabled: !!userId && !receipt.duplicate,
    staleTime: 15_000,
  });
  // No timer (TASK-1184). While the answer is not settled, re-read when the
  // answering turn completes (the saved answer lands with it) and on
  // app:resync; the delivery event below covers lifecycle moves. Remounting
  // this card reconstructs from the DB.
  const status = query.data?.reply_status;
  useLiveRefresh(() => { void queryClient.invalidateQueries({ queryKey }); }, {
    windowEvents: ["app:turn-complete"],
    enabled: !!userId && !receipt.duplicate && (status === "pending" || status === "unresolved"),
  });
  useEffect(() => {
    if (!userId || receipt.duplicate) return;
    const onDelivery = (event: Event) => {
      const detail = (event as CustomEvent<InterBotDeliveryEvent>).detail;
      if ((detail?.delivery_id === receipt.deliveryId || detail?.retry_of_delivery_id === receipt.deliveryId)
        && detail.sender_bot_id === receipt.senderBotId && detail.user_id === userId) {
        void queryClient.invalidateQueries({ queryKey: ["inter-bot-answer", receipt.deliveryId, receipt.senderBotId, userId] });
      }
    };
    window.addEventListener("app:inter-bot-delivery", onDelivery);
    return () => window.removeEventListener("app:inter-bot-delivery", onDelivery);
  }, [receipt.deliveryId, receipt.senderBotId, receipt.duplicate, queryClient, userId]);

  if (receipt.duplicate) return null; // Same idempotent delivery, already shown at its original send.
  const view = query.data;
  const slug = asBotSlug(receipt.targetBotId, party.bot ? [party.bot] : []);
  const canOpen = !!slug && !!view?.target_session_id;
  const openTarget = () => {
    if (!slug || !view?.target_session_id) return;
    navigateToBot(slug, { surface: "chat", thread: view.target_session_id,
      message: view.target_message_id });
  };
  const caption = interBotReplyCaption(view, receipt, party.name);

  return (
    <section aria-label={`Reply from ${party.name}`} className="min-w-0 border-t border-white/10 bg-slate-900/40 px-3 py-2.5">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-2 text-caption text-white/65">
          <span className="shrink-0">Reply from</span>
          <BotChip name={party.name} palette={party.palette} avatar={party.bot?.avatar}
            avatarRender={party.bot?.avatar_render} size="xs" variant="plain" uppercase={false} />
          {view?.retry_delivery_id && <span className="text-white/60">· retried</span>}
        </span>
        {canOpen && <button type="button" className={ACTION} onClick={openTarget}
          aria-label={`Open ${party.name}'s ${view?.reply_status === "answered" ? "original reply" : "received message"} in chat`}>
          {view?.reply_status === "answered" ? "Original" : "View delivery"} <ArrowUpRight className="size-4" aria-hidden />
        </button>}
      </div>
      {view?.reply_status === "answered" && view.reply_text ? (
        <RichMarkdown content={emojiizeText(sanitizeMessageContent(view.reply_text))} htmlCards="compact"
          className="markdown-body chat-markdown mt-2 min-w-0 break-words text-body leading-relaxed text-white/90 [overflow-wrap:anywhere] [&_p]:my-1" />
      ) : (
        <p role="status" className="mt-1.5 text-caption leading-relaxed text-white/65">
          {query.isError ? "Couldn’t load this reply." : caption ?? (userId ? "Checking delivery…" : "Select a user to view this reply.")}
        </p>
      )}
      {query.isError && <button type="button" className={ACTION} onClick={() => void query.refetch()}>
        <RotateCcw className="size-4" aria-hidden /> Retry lookup
      </button>}
    </section>
  );
}
