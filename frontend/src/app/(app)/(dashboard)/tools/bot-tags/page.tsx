"use client";

import { useMemo, useState, type ReactNode } from "react";
import { FileText, Lock, Pencil, Plus, Trash2 } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { toolsApi, type BotTag } from "@/app/tools/api";
import { setBotTagAssignment } from "@/app/tools/botTagAssignment";
import { useToolsContext } from "@/app/tools/useToolsContext";
import { useBotTagCatalog } from "@/app/tools/useBotTagCatalog";
import { isGrantTag } from "@/lib/botGrants";
import { tagBorderClassName, tagChipClassName } from "@/lib/botTagColors";
import { BEHAVIOR_TAG } from "@/lib/botTags";
import { useBots } from "@/lib/useBots";
import { Button, Notice } from "@/lib/ui";
import RetryButton from "../../tasks/_components/RetryButton";
import ToolsPageShell from "../_components/ToolsPageShell";
import { TagEditDialog, type TagDialogFocus } from "./_components/TagEditDialog";
import { removeTagEverywhere } from "./_components/tagPanelState";
import { TAG_INSTRUCTIONS_QUERY_KEY } from "./_components/tagInstructions";
import { TagUsedBy } from "./_components/TagUsedBy";
import { GrantUsedBy } from "./_components/GrantUsedBy";
import { BEHAVIOR_ORDER } from "../bots/_lib/tagChips";
import { hasTechnicalDetails, plainBuiltinSummary } from "./_components/builtinTagCopy";
import { emitAppEvent } from "@/lib/appEvents";
import { ADMIN_ONLY_NOTE, useIsAdmin } from "@/lib/useIsAdmin";

/**
 * The open tag dialog: a slug to edit, or null for New tag. `seq` keys one
 * dialog session; `slug` follows a create or rename that landed mid-session.
 */
type DialogState = { seq: number; slug: string | null; focus: TagDialogFocus | null };

/** Separate cards below a 64rem list container, divided rows above it (TASK-3236). */
const TAG_LIST = "space-y-2 @[64rem]:space-y-0 @[64rem]:divide-y @[64rem]:divide-white/5";

/**
 * Bot tag catalog (TASK-1329, BOT_TAGS.md §8/§9). Behaviour tag definitions
 * are code vocabulary and read-only here; custom tags are created and edited
 * (details, an atomic slug rename and their instructions, TASK-1249) in one
 * dialog (TASK-1525), and deleted from the row. Assignments are managed in place (TASK-1398) through the bot
 * editor's patchBotProfile({ tags }); a profile-less bot's assignment is
 * removed through the assignment endpoint, because it has no editor.
 */
export default function ToolsBotTagsPage() {
  const catalog = useBotTagCatalog();
  const isAdmin = useIsAdmin();
  const { bots } = useBots({ includeInactive: true });
  const { selectedUser } = useToolsContext();
  const botsBySlug = useMemo(() => new Map(bots.map((bot) => [bot.slug, bot])), [bots]);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const rows = catalog.data ?? [];
  const behavior = rows
    .filter((tag) => tag.kind === "behavior")
    .sort((a, b) => BEHAVIOR_ORDER.indexOf(a.slug) - BEHAVIOR_ORDER.indexOf(b.slug));
  const roles = rows.filter((tag) => tag.kind === "role").sort((a, b) => a.slug.localeCompare(b.slug));

  const run = async (key: string, action: () => Promise<unknown>, done: string, after?: () => void) => {
    setBusy(key);
    setError(null);
    setMessage(null);
    try {
      await action();
      after?.();
      setMessage(done);
      await catalog.invalidate();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Request failed");
    } finally {
      setBusy(null);
    }
  };

  const openDialog = (slug: string | null, focus: TagDialogFocus | null) => {
    setDialog((d) => ({ seq: (d?.seq ?? 0) + 1, slug, focus }));
    setMessage(null);
    setError(null);
  };
  const dialogTag = dialog?.slug ? rows.find((t) => t.slug === dialog.slug) ?? null : null;
  const refresh = async (slug: string) => {
    setDialog((d) => (d ? { ...d, slug } : d));
    await Promise.all([catalog.invalidate(), queryClient.invalidateQueries({ queryKey: TAG_INSTRUCTIONS_QUERY_KEY })]);
  };

  /**
   * The server refuses to delete a tag that is still assigned, so an in-use
   * tag is taken off each bot first (the same writes as the row's ×), then
   * deleted. A failure stops there and says so. Whatever landed is refreshed
   * either way, so the row and a retry start from the current assignments.
   */
  const remove = async (tag: BotTag) => {
    setBusy(`delete:${tag.slug}`);
    setError(null);
    setMessage(null);
    const result = await removeTagEverywhere(tag, {
      unassignProfile: (bot, slug) => setBotTagAssignment(toolsApi, { bot, tag: slug, on: false, updatedBy: selectedUser }),
      unassignOrphan: (slug, bot) => toolsApi.removeBotTagAssignment(slug, bot),
      deleteTag: (slug) => toolsApi.deleteBotTag(slug),
    });
    if (result.unassigned.length) emitAppEvent("app:bots-updated");
    if (result.ok) {
      setDeleting(null);
      setMessage(`Deleted ${tag.slug}.`);
    } else {
      setError(result.unassigned.length
        ? `Removed from ${result.unassigned.length} of ${tag.used_by.length} bots, then stopped: ${result.error}`
        : result.error);
    }
    await catalog.invalidate().catch(() => undefined);
    setBusy(null);
  };

  const removeOrphan = (tag: BotTag, bot: string) =>
    void run(`${tag.slug}:${bot}`, () => toolsApi.removeBotTagAssignment(tag.slug, bot), `Removed ${tag.slug} from ${bot}.`,
      () => emitAppEvent("app:bots-updated"));

  const assign = (tag: BotTag, bot: string, on: boolean) => {
    const name = botsBySlug.get(bot)?.name ?? bot;
    void run(`${tag.slug}:${bot}`,
      () => setBotTagAssignment(toolsApi, { bot, tag: tag.slug, on, updatedBy: selectedUser }),
      on ? `Added ${tag.name} to ${name}.` : `Removed ${tag.name} from ${name}.`,
      () => emitAppEvent("app:bots-updated"));
  };

  /** Whose bots this person can't be shown: the server leaves private bots out, so a list or count here would be wrong. */
  const usersHidden = (tag: BotTag) => !isAdmin && tag.slug === BEHAVIOR_TAG.private;

  const usedBy = (tag: BotTag) => usersHidden(tag) ? (
    <p className="text-body text-white/55">Only an admin can see which bots are private.</p>
  ) : isGrantTag(tag.slug) ? (
    <GrantUsedBy tag={tag} bots={botsBySlug} allBots={bots} />
  ) : (
    <TagUsedBy tag={tag} bots={botsBySlug} allBots={bots} busy={busy !== null} readOnly={!isAdmin}
      onAssign={(bot, on) => assign(tag, bot, on)} onRemoveOrphan={(bot) => removeOrphan(tag, bot)} />
  );

  // One name per tag (TASK-2401): the slug, instruction key and capabilities live in the Edit dialog.
  const tagHeader = (tag: BotTag, builtin: boolean) => (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      {builtin
        ? <span className="min-w-0 truncate text-reading font-medium text-white/90" title={tag.slug}>{tag.name}</span>
        : <span data-tag-chip title={tag.slug} className={`min-w-0 truncate rounded border px-1.5 text-reading font-medium ${tagChipClassName(tag.slug, tag)}`}>{tag.name}</span>}
      {isGrantTag(tag.slug) && (
        <span title="Only an admin (or a bot allowed to manage grants) can give or take this, with a reason"
          className="inline-flex items-center gap-1 rounded-full grant-gold-panel px-2 py-0.5 text-caption font-semibold uppercase tracking-wider">
          <span className="grant-gold-text">grant</span>
        </span>
      )}
    </div>
  );

  const builtinDescription = (tag: BotTag) => (
    <div className="space-y-1">
      <p className="max-w-[70ch] text-body leading-snug text-white/70">{plainBuiltinSummary(tag)}</p>
      {hasTechnicalDetails(tag) && (
        <details className="group text-caption text-white/50">
          <summary className="cursor-pointer select-none hover:text-white/75">Details</summary>
          <p className="mt-1 max-w-[70ch] leading-snug"><span className="font-mono text-white/60">{tag.slug}</span> · {tag.description}</p>
        </details>
      )}
    </div>
  );

  /**
   * One tag, the same shape in both sections so the bots line up (TASK-3236). In a list container of
   * 64rem or more it is a row: name and description beside the bots, actions at the end. Narrower, each
   * tag is its own card: name, bot count and icon actions on one line, the description, then the bots
   * indented under a rule in the tag's colour. The bots are a fixed grid either way (TagUsedBy).
   */
  const tagRow = (tag: BotTag, builtin: boolean, actions?: ReactNode) => {
    const count = tag.used_by.length;
    return (
      <div className="flex flex-col gap-y-2 rounded-lg border border-white/10 bg-white/[0.02] p-3 @[64rem]:grid @[64rem]:grid-cols-[minmax(0,2fr)_minmax(0,3fr)_minmax(0,auto)] @[64rem]:grid-rows-[auto_1fr] @[64rem]:gap-x-4 @[64rem]:gap-y-1.5 @[64rem]:rounded-none @[64rem]:border-0 @[64rem]:bg-transparent @[64rem]:p-0">
        {/* Wraps only when the actions alone outgrow the line (the delete confirmation); the name side truncates first. */}
        <div className="flex flex-wrap items-center justify-end gap-x-2 gap-y-1 @[64rem]:contents">
          <div className="flex min-w-0 flex-1 items-center gap-2 @[64rem]:col-start-1 @[64rem]:row-start-1 @[64rem]:self-start">
            {tagHeader(tag, builtin)}
            {!usersHidden(tag) && <span className="shrink-0 whitespace-nowrap text-caption text-white/50 @[64rem]:hidden">{count} {count === 1 ? "bot" : "bots"}</span>}
          </div>
          {actions && (
            <div className="flex shrink-0 items-center justify-end gap-0.5 @[64rem]:col-start-3 @[64rem]:row-start-1 @[64rem]:self-start">{actions}</div>
          )}
        </div>
        <div className="empty:hidden @[64rem]:col-start-1 @[64rem]:row-start-2">
          {builtin ? builtinDescription(tag) : tag.description && (
            <p className="max-w-[70ch] text-body leading-snug text-white/70">{tag.description}</p>
          )}
        </div>
        <div className={`ml-1 min-w-0 border-l-2 pl-3 ${tagBorderClassName(tag.slug, tag)} @[64rem]:col-start-2 @[64rem]:row-span-2 @[64rem]:row-start-1 @[64rem]:ml-0 @[64rem]:border-l-0 @[64rem]:pl-0`}>
          {usedBy(tag)}
        </div>
      </div>
    );
  };

  return (
    <ToolsPageShell
      header={
        <div className="px-1 pt-1">
          <h1 className="text-title font-semibold text-[var(--text-primary)]">Bot Tags</h1>
          <p className="text-body text-white/60">Tags change how a bot behaves and what work it gets. {isAdmin ? "Add or remove bots right on each row." : ADMIN_ONLY_NOTE}</p>
        </div>
      }
      contentClassName="block"
      mainClassName="space-y-3"
    >
      {message && <Notice tone="success">{message}</Notice>}
      {error && <Notice tone="error">{error}</Notice>}
      {catalog.error && (
        <Notice tone="error" action={<RetryButton onRetry={() => void catalog.refetch()} retrying={catalog.isFetching} label="Retry loading tags" />}>
          Tag catalog unavailable: {catalog.error instanceof Error ? catalog.error.message : "request failed"}
        </Notice>
      )}
      {catalog.isPending && <p className="px-1 text-body text-white/55">Loading tags…</p>}

      {behavior.length > 0 && (
        <section className="@container rounded-lg border border-white/10 bg-black/20 p-3">
          <h2 className="mb-1 flex items-center gap-1.5 text-label uppercase tracking-[0.12em] text-white/55">
            <Lock className="h-3 w-3" />Built-in
          </h2>
          <p className="mb-2 text-body text-white/55">These come with BawtHub and can't be edited. They change who can see or reach a bot{isAdmin && ", so adding or removing one asks first"}.</p>
          <ul className={TAG_LIST}>
            {behavior.map((tag) => (
              <li key={tag.slug} className="@[64rem]:py-2.5">{tagRow(tag, true)}</li>
            ))}
          </ul>
        </section>
      )}

      {catalog.data && (
        <section className="@container rounded-lg border border-white/10 bg-black/20 p-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <div>
              <h2 className="text-label uppercase tracking-[0.12em] text-white/55">{isAdmin ? "Your tags" : "Custom tags"}</h2>
              <p className="text-body text-white/55">{isAdmin ? "Roles you define." : "Roles defined for this BawtHub."} Each one gives its bots instructions and a kind of work to pick up.</p>
            </div>
            {isAdmin && <Button size="sm" variant="accent" onClick={() => openDialog(null, "name")}>
              <Plus className="h-3.5 w-3.5" />
              New tag
            </Button>}
          </div>
          {roles.length === 0 && <p className="text-body text-white/55">No custom tags yet.</p>}
          <ul className={TAG_LIST}>
            {roles.map((tag) => {
              const inUse = tag.used_by.length > 0;
              return (
                <li key={tag.slug} className="@[64rem]:py-2.5">
                  {deleting === tag.slug ? (
                    tagRow(tag, false, (
                      <span role="alertdialog" aria-label={`Delete ${tag.name}`} className="flex flex-wrap items-center justify-end gap-1">
                        <span className="text-label text-red-100">{inUse ? `Remove from ${tag.used_by.length} bot${tag.used_by.length === 1 ? "" : "s"} and delete?` : "Delete?"}</span>
                        <Button size="sm" variant="danger" autoFocus loading={busy === `delete:${tag.slug}`} disabled={busy !== null} onClick={() => void remove(tag)}>Delete</Button>
                        <Button size="sm" variant="ghost" disabled={busy === `delete:${tag.slug}`} onClick={() => setDeleting(null)}>Cancel</Button>
                      </span>
                    ))
                  ) : (
                    tagRow(tag, false, isAdmin && (
                        <>
                          {/* Icon-only in the card layout; the words come back beside the bots column. */}
                          {tag.prompt_key && (
                            <Button size="sm" variant="ghost" disabled={busy !== null} className="touch-target"
                              aria-label={`Instructions for ${tag.name}`} title={`Instructions for ${tag.name}`}
                              onClick={() => openDialog(tag.slug, "instructions")}>
                              <FileText className="h-3.5 w-3.5" /><span className="hidden @[64rem]:inline">Instructions</span>
                            </Button>
                          )}
                          <Button size="sm" variant="ghost" disabled={busy !== null} className="touch-target"
                            aria-label={`Edit ${tag.name}`} title={`Edit ${tag.name}`}
                            onClick={() => openDialog(tag.slug, null)}>
                            <Pencil className="h-3.5 w-3.5" /><span className="hidden @[64rem]:inline">Edit</span>
                          </Button>
                          <Button size="sm" variant="ghost" disabled={busy !== null} aria-label={`Delete ${tag.name}`} title={`Delete ${tag.name}`}
                            className="touch-target text-white/45 hover:text-red-300"
                            onClick={() => setDeleting(tag.slug)}>
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </>
                    ))
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {dialog && (
        <TagEditDialog key={dialog.seq} tag={dialogTag} focus={dialog.focus} selectedUser={selectedUser}
          onChanged={refresh} onClose={() => setDialog(null)}
          onSaved={(done) => { setDialog(null); setMessage(done); }} />
      )}
    </ToolsPageShell>
  );
}
