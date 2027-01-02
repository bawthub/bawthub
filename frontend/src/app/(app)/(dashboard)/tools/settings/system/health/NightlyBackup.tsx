import { useState } from "react";
import { ChevronRight, HardDrive } from "lucide-react";
import { BACKUP_KEY_PAGE, useBackupKey } from "@/app/backupKey/useBackupKey";
import { useNightlyBackup } from "@/app/backupKey/useNightlyBackup";
import Link from "@/lib/AppLink";
import { BotSelect } from "@/lib/bots/BotSelect";
import { useRouter } from "@/lib/routing";
import { Button } from "@/lib/ui";
import { isAgentBot, useBots } from "@/lib/useBots";
import { replyInChat } from "../../../../playground/replyInChat";

const messages = {
  unknown: ["Status unavailable", "The schedule may still be on. Check before setting it up again.", "Check BawtHub’s backup status on its computer. Tell me when the last good copy was made. Don’t change anything."],
  off: ["Not set up", "Back up BawtHub every night. You choose a second place, like a USB drive or another computer.", "Set up BawtHub’s nightly backup for 3:30 AM and keep the last 7. Ask me where to put the second copy before you start. Check that the first backup can be read."],
  pending: ["Waiting for the first backup", "No completed backup has been reported yet.", "Check whether the first BawtHub backup is scheduled. If it isn’t running, make a backup now."],
  local: ["Only one location", "A disk failure could take the backups too. Keep a second copy on a different drive or computer.", "Help me keep a second copy of my nightly BawtHub backup. Ask me where to put it. Keep the current schedule."],
  both: ["Both saved", "Both copies finished. To make another backup now, ask a bot.", "Make a BawtHub backup now using the current settings. Tell me when both copies finish."],
  failed: ["Backup failed", "Check the error below before trying again.", "Check why my BawtHub backup failed. Show me how to fix it before retrying. Don’t delete anything."],
  partial: ["Second copy failed", "Saved on the BawtHub computer. Check that the second drive or network share is connected.", "Check why the second copy failed. Help me reconnect the right folder and make a fresh backup in both places. Ask before changing the destination."],
  missed: ["Missed a night", "The last backup didn’t finish on time. Was the BawtHub computer on?", "Check why BawtHub missed its nightly backup. If a backup isn’t already running, make one now and check the copies."],
  running: ["Backing up now", "You can keep using BawtHub. The times below show the last completed copies.", ""],
};
const change = "Help me change my BawtHub backup settings. Ask me what to change about the time, number to keep or second location before making changes.";
const when = (date?: string | null) => date && Number.isFinite(Date.parse(date)) ? new Date(date).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "No copy recorded";

function Ask({ draft, cancel }: { draft: string; cancel: () => void }) {
  const router = useRouter();
  const { bots } = useBots();
  const agents = bots.filter(isAgentBot);
  const [slug, choose] = useState("");
  const bot = agents.find(b => b.slug === slug);
  return <div className="space-y-3 border-t border-white/10 py-4">
    <h3 className="font-semibold">Who should help?</h3>
    <p>Choose a bot that can use the BawtHub computer. Keep the second location private. Never send your recovery file in chat.</p>
    <BotSelect bots={agents} value={slug} onChange={choose} className="max-w-full" />
    <p className="rounded-lg bg-white/5 p-3">{draft}</p>
    <p className="text-label text-white/75">You can edit this in chat. Nothing has been sent.</p>
    <div className="flex gap-2"><Button onClick={cancel}>Cancel</Button>
      <Button variant="primary" disabled={!bot} onClick={() => bot && replyInChat(bot.slug, draft, router.push)}>Open in chat</Button></div>
  </div>;
}

export default function NightlyBackup() {
  const [expanded, toggle] = useState<boolean>();
  const [draft, ask] = useState("");
  const key = useBackupKey(true);
  const query = useNightlyBackup();
  const report = query.isError ? null : query.data?.report;
  const kind = !report ? "unknown" : report.enabled ? report.kind : "off";
  const [title, reason, prompt] = messages[kind];
  const error = kind === "failed" || kind === "partial";
  const open = expanded ?? (error || kind === "missed");
  const tone = error ? "text-red-400" : kind === "both" || kind === "running" ? "text-emerald-400" : "text-amber-400";
  const keyText = key.isError || !key.data?.available ? "Key status unavailable" : key.data.confirmedAt ? "Encryption key saved" : "Encryption key not confirmed";
  return <section className="@container min-w-0 rounded-xl border border-white/10 text-body">
    <button type="button" aria-expanded={open} aria-busy={query.isFetching} disabled={query.isFetching} className="flex min-h-11 w-full items-center gap-3 p-4 text-left" onClick={() => { toggle(!open); if (!open) void query.refetch(); }}>
      <HardDrive className="h-5 w-5 shrink-0" /><span className="flex min-w-0 flex-1 flex-col gap-1 @[34rem]:flex-row @[34rem]:justify-between">
        <strong>Nightly backup{query.isRefetching && " · Checking…"}</strong><span className={tone}>{query.isPending ? "Checking…" : title}{kind === "both" && ` · ${when(report?.copiedAt)}`}{kind === "running" && ` since ${when(report?.status.startedAt)}`}</span>
        <span className="text-label text-white/75">{keyText}</span></span><ChevronRight className={`h-4 w-4 shrink-0 ${open ? "rotate-90" : ""}`} />
    </button>
    {open && <div className="border-t border-white/10 px-4">
      <div className="flex flex-col gap-3 py-4 @[28rem]:flex-row @[28rem]:items-center"><p className="flex-1">{reason}</p>
        {prompt && !draft && <Button variant="primary" onClick={() => ask(prompt)}>Ask a bot</Button>}</div>
      {report?.enabled && <>
        <div className="grid gap-4 border-y border-white/10 py-3 @[28rem]:grid-cols-2">
          <div><h3 className="text-label text-white/75">BawtHub computer</h3><p>{when(report.status.lastGoodAt)}</p><code className="text-label [overflow-wrap:anywhere]">{report.folder}</code></div>
          <div><h3 className="text-label text-white/75">Second copy</h3><p>{report.second ? when(report.copiedAt) : "Not set up"}</p><code className="text-label [overflow-wrap:anywhere]">{report.second}</code></div>
        </div>
        <p className="py-3">Nightly at {report.at} on the BawtHub computer · Keep {report.keep}</p>
        {error && <details className="pb-3"><summary className="cursor-pointer">Error details</summary><p className="[overflow-wrap:anywhere]">{report.status.message || "No details recorded"}</p></details>}
        {kind !== "running" && !draft && <Button onClick={() => ask(change)}>Change settings</Button>}
      </>}
      {draft && <Ask draft={draft} cancel={() => ask("")} />}
      <div className="py-3"><Link className="underline" to={BACKUP_KEY_PAGE}>Recovery file</Link></div>
    </div>}
  </section>;
}
