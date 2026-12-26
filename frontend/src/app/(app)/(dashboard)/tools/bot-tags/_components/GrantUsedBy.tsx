import { useState } from "react";
import { ShieldCheck, X } from "lucide-react";
import type { BotTag } from "@/app/tools/api";
import { assignableBots, botSettingsHref } from "@/app/tools/botTagAssignment";
import { BotChip } from "@/lib/bots/BotChip";
import { BotSelect } from "@/lib/bots/BotSelect";
import { useGranterLabel } from "@/app/chat/OpsApproverBadge";
import { useBotColors } from "@/lib/bots/useBotColors";
import Link from "@/lib/AppLink";
import { getPalette } from "@/lib/botColorUtils";
import { GRANT_REASON_MAX, type BotGrant } from "@/lib/botGrants";
import { findGrant, useBotGrants, useSetBotGrant } from "@/app/tools/botGrantsApi";
import { isPrivateBot } from "@/lib/botTags";
import type { BotRecord } from "@/lib/useBots";
import { Button, Textarea } from "@/lib/ui";

type Pending = { bot: string; granted: boolean };

function GrantedLine({ grant }: { grant: BotGrant | null }) {
  const granter = useGranterLabel(grant?.grantedBy ?? null);
  const at = grant?.grantedAt ? new Date(grant.grantedAt) : null;
  const when = at && !Number.isNaN(at.getTime())
    ? at.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : null;
  if (!granter && !when) return null;
  return (
    <span className="text-caption text-white/60">
      {granter ? <>granted by <span className="font-medium text-grant-gold-strong">{granter}</span></> : "granted"}
      {when ? <> at <time dateTime={grant?.grantedAt ?? undefined}>{when}</time></> : null}
    </span>
  );
}

/**
 * "Used by" for a grant tag (TASK-1609). A grant moves only through the grant
 * route, with a reason, and only for a verified person; the profile tag write
 * refuses it (`grant_locked`). Each holder shows who granted it and when.
 */
export function GrantUsedBy({
  tag,
  bots,
  allBots,
}: {
  tag: BotTag;
  bots: Map<string, BotRecord>;
  allBots: BotRecord[];
}) {
  const colorMap = useBotColors();
  const grants = useBotGrants();
  const setGrant = useSetBotGrant();
  const [pending, setPending] = useState<Pending | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const canManage = grants.data?.canManage === true && grants.data.supported;
  const candidates = assignableBots(allBots, tag.used_by).filter((bot) => !isPrivateBot(bot));
  const nameOf = (slug: string) => bots.get(slug)?.name ?? slug;
  const trimmed = reason.trim();

  const open = (bot: string, granted: boolean) => {
    setPending({ bot, granted });
    setReason("");
    setError(null);
  };
  const submit = () => {
    if (!pending || !trimmed) return;
    setGrant.mutate({ tag: tag.slug, bot: pending.bot, input: { granted: pending.granted, reason: trimmed } }, {
      onSuccess: () => { setPending(null); setReason(""); },
      onError: (err) => setError(err instanceof Error ? err.message : "The grant failed"),
    });
  };

  return (
    <div className="space-y-2">
      <ul className="flex flex-col gap-1.5">
        {tag.used_by.length === 0 && <li className="text-label text-white/45">No bot holds this grant</li>}
        {tag.used_by.map((use) => {
          const bot = bots.get(use.bot);
          const palette = bot ? getPalette(colorMap, bot.color) : null;
          return (
            <li key={use.bot} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-lg grant-gold-panel py-1 pl-1 pr-1">
              <Link href={botSettingsHref(use.bot)} title={`Open ${nameOf(use.bot)} settings`}
                className="inline-flex min-w-0 items-center rounded-md py-0.5 pl-0.5 pr-1.5 hover:brightness-125 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-grant-gold">
                {bot ? (
                  <BotChip name={bot.name} palette={palette} avatar={bot.avatar} avatarRender={bot.avatar_render}
                    size="md" variant="plain" uppercase={false} opsApprover />
                ) : (
                  <span className="px-1 font-mono text-label text-white/80">{use.bot}</span>
                )}
              </Link>
              <span className="min-w-0 flex-1"><GrantedLine grant={findGrant(grants.data, tag.slug, use.bot)} /></span>
              {canManage && (
                <button type="button" disabled={setGrant.isPending} aria-label={`Revoke ${tag.name} from ${nameOf(use.bot)}`}
                  title={`Revoke ${tag.name} from ${nameOf(use.bot)}`}
                  className="relative inline-flex h-7 w-7 items-center justify-center rounded text-white/60 after:absolute after:-inset-2 after:content-[''] hover:bg-white/10 hover:text-white disabled:opacity-30"
                  onClick={() => open(use.bot, false)}><X className="h-3.5 w-3.5" /></button>
              )}
            </li>
          );
        })}
      </ul>

      {canManage && candidates.length > 0 && !pending && (
        <BotSelect bots={candidates} value={null} onChange={(slug) => open(slug, true)} colorMap={colorMap}
          placeholder="Grant to a bot" ariaLabel={`Grant ${tag.name} to a bot`} groupByKind size="md" />
      )}
      {grants.data && !canManage && (
        <p className="text-caption text-white/50"
          title={grants.data.supported ? "Bots use bots_grant_set; the runtime setting ops_grant_manager_capability names which bots may (unset means persons only)." : undefined}>
          {grants.data.supported
            ? "Only a signed-in person can give or take this, unless a bot has been allowed to manage grants."
            : "This llm-bawt has no grant route yet."}
        </p>
      )}
      {grants.error && <p role="alert" className="text-caption text-red-300">Grants unavailable: {grants.error.message}</p>}

      {pending && (
        <div role="dialog" aria-label={`${pending.granted ? "Grant" : "Revoke"} ${tag.name}`}
          className="space-y-2 rounded-lg grant-gold-panel px-3 py-2.5">
          <p className="flex items-center gap-1.5 text-body font-medium text-white/90">
            <ShieldCheck className="h-4 w-4 text-grant-gold" aria-hidden />
            {pending.granted ? `Grant ${tag.name} to ${nameOf(pending.bot)}?` : `Revoke ${tag.name} from ${nameOf(pending.bot)}?`}
          </p>
          {pending.granted && tag.description && <p className="text-caption text-white/60">{tag.description}</p>}
          <label className="block space-y-1">
            <span className="text-caption font-medium text-white/70">Reason (recorded with the grant)</span>
            <Textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={GRANT_REASON_MAX}
              minRows={2} autoGrow autoFocus placeholder="Why this bot is ordained" />
          </label>
          {error && <p role="alert" className="text-caption text-red-300">{error}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant={pending.granted ? "accent" : "danger"} disabled={!trimmed || setGrant.isPending} onClick={submit}>
              {setGrant.isPending ? "Saving…" : pending.granted ? "Grant" : "Revoke"}
            </Button>
            <Button size="sm" variant="ghost" disabled={setGrant.isPending} onClick={() => setPending(null)}>Cancel</Button>
          </div>
        </div>
      )}
    </div>
  );
}
