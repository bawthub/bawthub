import { useEffect, useRef, useState } from "react";
import CommitPreviewDialog from "@/app/chat/changedFiles/CommitPreviewDialog";
import { isAgentBot, useBots } from "@/lib/useBots";
import { BotSelect } from "@/app/chat/BotSelect";
import type { WorkspaceFile } from "../workspace/types";
import { renderDecisionRequest, type DecisionRequest } from "./buildDecisionPrompt";
import { buildWorkspaceDelivery, type WorkspaceDeliveryInput } from "./buildWorkspaceDelivery";
import { workspaceCommitSummary } from "./workspaceCommitPreview";
import RecipientContextStatus from "./RecipientContextStatus";
import { randomUuid } from "@/lib/randomUuid";

type Delivery = Omit<WorkspaceDeliveryInput, "message" | "additionalMessage" | "resetContext" | "idempotencyKey">;

export default function WorkspaceCommitDialog({
  request, files, delivery, onSent, onCancel,
}: {
  request: DecisionRequest;
  files: WorkspaceFile[];
  delivery: Delivery;
  onSent: (botId: string) => void;
  onCancel: () => void;
}) {
  // Freeze the complete reviewed scope, not just its text: the page keeps updating behind it.
  const [snapshot] = useState(() => ({
    request, summary: workspaceCommitSummary(files), delivery,
  }));
  const [recipient, setRecipient] = useState(snapshot.delivery.targetBotId);
  const [resetContext, setResetContext] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [template, setTemplate] = useState<{ prompt: string; loading: boolean; error: string | null }>({ prompt: "", loading: true, error: null });
  const [loadAttempt, setLoadAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    void renderDecisionRequest(snapshot.request).then(
      (prompt) => { if (active) setTemplate({ prompt, loading: false, error: null }); },
      (err: unknown) => { if (active) setTemplate({ prompt: "", loading: false, error: err instanceof Error ? err.message : "Prompt unavailable" }); },
    );
    return () => { active = false; };
  }, [snapshot, loadAttempt]);
  const inFlight = useRef(false);
  const attempt = useRef<{ signature: string; key: string } | null>(null);
  const { bots } = useBots();
  const agents = bots.filter(isAgentBot);
  const validRecipient = agents.some((bot) => bot.slug === recipient);

  async function send(message: string) {
    if (inFlight.current || template.loading || template.error || !template.prompt || !validRecipient || !message.trim()) return;
    inFlight.current = true;
    setSending(true);
    setError(null);
    try {
      // Exact retries share a key; editing the request/recipient is a new attempt.
      const signature = JSON.stringify([message, recipient, resetContext]);
      if (attempt.current?.signature !== signature) {
        attempt.current = { signature, key: `repos:review:${randomUuid()}` };
      }
      const response = await fetch("/api/chat/proxy/v1/inter-bot-deliveries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildWorkspaceDelivery({
          ...snapshot.delivery,
          targetBotId: recipient,
          message,
          resetContext,
          idempotencyKey: attempt.current.key,
        })),
      });
      if (!response.ok) {
        const detail = await response.text().catch(() => "");
        throw new Error(detail || "Delivery failed");
      }
      onSent(recipient);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Send failed");
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }

  return (
    <CommitPreviewDialog
      state={{ phase: sending ? "sending" : template.loading ? "loading" : "ready", summary: snapshot.summary, prompt: template.prompt }}
      evidence={snapshot.request.evidence}
      error={template.error ?? error}
      confirmDisabled={!!template.error || !template.prompt || !validRecipient || !snapshot.delivery.userId.trim() || !snapshot.summary.files.length}
      onConfirm={(message) => { void send(message); }}
      onCancel={() => { if (!inFlight.current) onCancel(); }}
    >
      <div className="space-y-3">
        {template.error && (
          <button type="button" onClick={() => {
            setTemplate({ prompt: "", loading: true, error: null });
            setLoadAttempt((value) => value + 1);
          }} className="min-h-11 rounded-lg px-3 text-body text-sky-200 hover:bg-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70">
            Retry loading prompt
          </button>
        )}
        <div className="space-y-1.5 text-body text-white/70">
          <span className="block">Send to</span>
          <BotSelect
            bots={agents}
            value={recipient}
            onChange={setRecipient}
            disabled={sending}
            placeholder="Select agent…"
            ariaLabel="Agent recipient"
            size="md"
            zClassName="z-[1100]"
            className="min-h-11 w-full justify-between"
          />
        </div>
        <div className="grid gap-3 rounded-lg border border-white/10 px-3 py-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
          <label className="flex min-h-11 min-w-0 cursor-pointer items-center gap-3 text-body text-white/70">
            <input type="checkbox" checked={resetContext} disabled={sending}
              onChange={(event) => setResetContext(event.target.checked)} />
            <span>Reset context first<span className="block text-caption text-white/60">Wait for any active turn, then start this request in fresh context.</span></span>
          </label>
          <RecipientContextStatus botId={validRecipient ? recipient : ""} userId={snapshot.delivery.userId} />
        </div>
        <p className="text-caption text-white/50">Scope captured when this review opened. The bot must recheck Git status and ownership before staging.</p>
      </div>
    </CommitPreviewDialog>
  );
}
