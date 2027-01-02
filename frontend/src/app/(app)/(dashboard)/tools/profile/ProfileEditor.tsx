"use client";

import { useEffect, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Input, Textarea, useSaveSection } from "@/lib/ui";
import IdentityColorPicker from "@/app/_components/IdentityColorPicker";
import { useLiveRefresh } from "@/lib/notifications/liveRefresh";
import { toolsApi, type ProfileDetail } from "@/app/tools/api";
import { profileEditorKey, readProfile, useSaveProfileFields, type ProfileTarget } from "@/app/tools/profileEditorApi";
import { onAppEvent } from "@/lib/appEvents";
import { idForName } from "@/lib/botSlug";
import { setBotPortrait, useBots } from "@/lib/useBots";
import { botAliasTarget } from "@/app/(app)/(fullscreen)/_botShell/botRouteState";
import { BotAvatar } from "@/lib/bots/BotAvatar";
import { BotPortrait } from "@/lib/bots/BotPortrait";
import { getPalette } from "@/lib/botColorUtils";
import { useIdentityColorMap } from "@/lib/useIdentityColors";
import { useIsAdmin } from "@/lib/useIsAdmin";
import { busyClick } from "@/lib/pressFeedback";
import { regenerateProfileSummary } from "../settings/profile/profileSummaryApi";
import { PortraitEditor } from "./PortraitEditor";
import { ProfileAvatarEditor } from "./ProfileAvatarEditor";
import ProfileAttributesPanel, { UserProfileAttributesPanel } from "./ProfileAttributesPanel";
import ProfileSummaryCard from "./ProfileSummaryCard";
import DesktopColumns from "../_components/DesktopColumns";

const card = "min-w-0 space-y-3 rounded-2xl border border-white/10 bg-white/[0.03] p-3 @md:p-4";
const detailsFields = ["display_name", "avatar", "description", "email"] as const;
/** `bot_profile_changed` as far as the profile shows it. */
type BotIdentityChanged = { bot_id?: string; renamed_from?: string; identity?: { name: string; renaming_to: string | null } };
type Draft = Partial<Record<(typeof detailsFields)[number], string>>;

/** Only one mounted editor for the selected record. A tab switch can retain
 * drafts; selecting a different record must not attach its data to them. */
/** `aside` (Bots › Profile) sits beside the identity card on wide panes and
 * below it on narrow ones; the summary and attributes then fold into one row. */
export default function ProfileEditor({ target, aside }: { target: ProfileTarget; aside?: ReactNode }) {
  const { bots } = useBots({ includeInactive: true });
  const [record, setRecord] = useState({ key: 0, target });
  if (record.target.type !== target.type || record.target.id !== target.id) {
    // The same bot under a new ID (TASK-4564) is the same record.
    const renamed = target.type === "bot" && record.target.type === "bot" && botAliasTarget(record.target.id, bots) === target.id;
    setRecord({ key: record.key + (renamed ? 0 : 1), target });
  }
  return <ProfileEditorForRecord key={record.key} target={record.target} aside={aside} />;
}

function ProfileEditorForRecord({ target, aside }: { target: ProfileTarget; aside?: ReactNode }) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const isAdmin = useIsAdmin();
  const { bots } = useBots({ includeInactive: true });
  const portrait = target.type === "bot" ? bots.find((bot) => bot.slug === target.id)?.portrait : null;
  const colors = useIdentityColorMap();
  // Only an admin changes a bot; the page around it says so.
  const readOnly = target.type === "bot" && !isAdmin;
  const client = useQueryClient();
  const queryKey = profileEditorKey(target);
  const profile = useQuery({ queryKey, queryFn: () => readProfile(target), retry: false });
  const save = useSaveProfileFields(target);
  const [draft, setDraft] = useState<Draft>({});
  const [color, setColor] = useState<string | null>(null);
  const [colorKey, setColorKey] = useState(0);
  const [summary, setSummary] = useState<string | null>(null);
  const saved = profile.data;
  const value = (field: keyof Draft) => draft[field] ?? saved?.[field] ?? "";
  const set = (field: keyof Draft, next: string) => setDraft((current) => ({ ...current, [field]: next }));
  const patch = Object.fromEntries(detailsFields.flatMap((field) => {
    if (field === "email" && target.type !== "user") return [];
    const edited = draft[field];
    return edited === undefined || edited.trim() === (saved?.[field] ?? "") ? [] : [[field, edited.trim()]];
  }));
  const refresh = () => client.invalidateQueries({ queryKey, exact: true });
  useLiveRefresh(() => { void refresh(); }, { stateTopics: ["profile_summary"] });
  // The name was changed elsewhere, or an ID change began or ended. The event carries
  // both, so nothing is read again; `draft` holds what is being typed and isn't touched.
  useEffect(() => onAppEvent("app:bot-profile-changed", (detail) => {
    const { bot_id: id, renamed_from: from, identity } = (detail ?? {}) as BotIdentityChanged;
    if (target.type !== "bot" || !id || !identity || (from ?? id) !== target.id) return;
    const shown = client.getQueryData<ProfileDetail>(profileEditorKey(target));
    if (shown) client.setQueryData<ProfileDetail>(profileEditorKey({ type: "bot", id }), {
      ...shown, entity_id: id, display_name: identity.name, renaming_to: identity.renaming_to,
    });
  }), [client, target]);
  const attributes = useMutation({
    mutationFn: async (operation: () => Promise<unknown>) => { await operation(); },
    onSuccess: () => refresh(),
  });

  // TASK-4564: a bot's ID follows its name.
  const newId = target.type === "bot" && patch.display_name !== undefined ? idForName(target.id, patch.display_name) : null;
  const idNote = newId ? `Its ID changes to ${newId} too. Old links and messages still reach it.`
    : patch.display_name === undefined && saved?.renaming_to ? `Its ID changes to ${saved.renaming_to} once it finishes what it's doing.` : null;

  // Identity fields, colour and summary save together from the page's save bar.
  const fields = {
    ...patch,
    ...(color ? { color } : {}),
    ...(summary !== null && summary !== (saved?.summary ?? "") ? { summary } : {}),
  };
  const discard = () => { setDraft({}); setColor(null); setColorKey((key) => key + 1); setSummary(null); };
  useSaveSection({
    dirty: Object.keys(fields).length > 0,
    save: async () => { await save.mutateAsync(fields); discard(); },
    discard,
    // Bots registers its own; a user's record is the Users page's ?user=.
    leavesOn: (params) => target.type === "user" && params.get("user")?.trim() !== target.id,
  });

  if (!saved) {
    const state = profile.isError ? (
      <div className={card} role="alert">
        <p>Could not load this profile: {profile.error.message}</p>
        <Button size="sm" onClick={(event) => busyClick(event, () => profile.refetch())}>Try again</Button>
      </div>
    ) : <p className={card} role="status">Loading profile…</p>;
    // The aside (the bot's prompt) doesn't depend on this record; keep it usable.
    return aside ? <div className="@container min-w-0 space-y-3"><DesktopColumns split="aside">{state}<div className="min-w-0">{aside}</div></DesktopColumns></div> : state;
  }

  const error = save.error;
  const summaryError = save.variables?.summary !== undefined;
  // The editor is its own size container, so its desktop layout holds on
  // every page that embeds it (Bots, Users).
  const picture = portrait ? (
    <BotPortrait slug={target.id} version={portrait} className="h-[88px] w-[88px] @lg:h-[104px] @lg:w-[104px]"
      fallback={<BotAvatar size="hero" avatar={saved.avatar} avatarRender={saved.avatar_render} palette={getPalette(colors, saved.color)} />} />
  ) : null;
  const iconEditor = (
    <ProfileAvatarEditor
      compact={!!portrait}
      entityType={target.type} color={saved.color} avatar={value("avatar")}
      avatarRender={value("avatar") === (saved.avatar ?? "") ? saved.avatar_render : undefined}
      onChange={(next) => set("avatar", next)}
    />
  );
  const identity = (
      <section className={card} aria-label="Profile identity">
        <h2 className="text-reading font-semibold text-white">Profile identity</h2>
        {readOnly ? <>
          <div className="flex min-w-0 items-center gap-3">
            {picture}
            <BotAvatar size={picture ? "inline" : "hero"} entityType="bot" avatar={saved.avatar ?? ""} avatarRender={saved.avatar_render} palette={getPalette(colors, saved.color)} />
            <div className="min-w-0">
              <p className="break-words text-reading text-white/90">{saved.display_name || target.id}</p>
              <p className="break-all font-mono text-caption text-white/65">{target.id}</p>
            </div>
          </div>
          {saved.description && <p className="whitespace-pre-wrap break-words text-body text-white/75">{saved.description}</p>}
        </> : <>
        <fieldset disabled={save.isPending} className="m-0 min-w-0 space-y-3 border-0 p-0">
          <div className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-start gap-3">
            {picture ?? iconEditor}
            <div className={picture ? "min-w-0 space-y-1" : "min-w-0 space-y-3"}>
              {picture ? (
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2.5">
                  <p className="min-w-0 break-all font-mono text-caption text-white/65">{target.id}</p>
                  {iconEditor}
                </div>
              ) : <p className="break-all font-mono text-caption text-white/65">{target.id}</p>}
              <label className="block text-body text-white/85">
                Display name
                <Input className="mt-1 min-h-11" value={value("display_name")} onChange={(event) => set("display_name", event.target.value)} />
              </label>
              {idNote && <p role="status" className="break-words text-caption text-white/65">{idNote}</p>}
              {target.type === "user" && <label className="block text-body text-white/85">
                Profile email
                <Input className="mt-1 min-h-11" type="email" value={value("email")} onChange={(event) => set("email", event.target.value)} />
              </label>}
            </div>
          </div>
          <label className="block text-body text-white/85">
            Description
            <Textarea className="mt-1" rows={3} value={value("description")} onChange={(event) => set("description", event.target.value)} />
          </label>
        </fieldset>
        <IdentityColorPicker
          key={colorKey} value={saved.color} previewLabel={value("display_name") || target.id} label="Chat identity color" collapsible
          disabled={save.isPending} onChange={setColor}
        />
        </>}
        {target.type === "bot" && !readOnly && <PortraitEditor key={target.id} slug={target.id} hasPortrait={!!portrait} onChanged={(version) => setBotPortrait(client, target.id, version)} />}
        {error && !summaryError && <p role="alert" className="text-body text-red-300">{error.message}</p>}
        {profile.isRefetchError && <p role="alert" className="text-body text-red-300">Could not refresh this profile. <button type="button" className="underline" onClick={(event) => busyClick(event, () => profile.refetch())}>Retry</button></p>}
      </section>
  );
  // The server keeps a bot's summary and attributes from anyone who isn't an admin (TASK-4325).
  const summaryEditor = readOnly ? <p className="text-body text-white/60">Only an admin can see this bot&apos;s summary and attributes.</p> : (
      <ProfileSummaryEditor
        target={target} profile={saved}
        saving={save.isPending} error={summaryError ? error?.message : undefined}
        draft={summary} setDraft={setSummary}
      />
  );
  const AttributesPanel = target.type === "user" ? UserProfileAttributesPanel : ProfileAttributesPanel;
  const attributesPanel = readOnly ? null : (
      <AttributesPanel
        attributes={(saved.attributes ?? []).flatMap((row) => typeof row.id === "number" ? [{
          ...row, id: row.id, source: row.source ?? undefined, created_at: row.created_at ?? undefined, updated_at: row.updated_at ?? undefined,
        }] : [])}
        saving={attributes.isPending}
        onAdd={(input) => attributes.mutateAsync(() => toolsApi.upsertProfileAttribute({ ...input, entity_type: target.type, entity_id: target.id, source: "explicit" }))}
        onUpdate={(id, next) => attributes.mutateAsync(() => toolsApi.updateProfileAttribute(id, { value: next }))}
        onDelete={(id) => attributes.mutateAsync(() => toolsApi.deleteProfileAttribute(id))}
      />
  );

  if (aside) {
    const count = saved.attributes?.length ?? 0;
    return (
      <div className="@container min-w-0 space-y-3">
        <DesktopColumns split="aside">
          {identity}
          <div className="min-w-0">{aside}</div>
        </DesktopColumns>
        <section aria-label="Profile summary and attributes" className="min-w-0 rounded-2xl border border-white/10 bg-white/[0.03]">
          <button type="button" aria-expanded={detailsOpen} onClick={() => setDetailsOpen((open) => !open)}
            className="flex min-h-12 w-full items-center justify-between gap-2 rounded-2xl px-3 text-left text-body text-white/80 hover:bg-white/[0.04] @md:px-4">
            <span>Profile summary &amp; attributes{!readOnly && <> <span className="text-white/45">({count})</span></>}</span>
            {detailsOpen ? <ChevronDown className="h-4 w-4 text-white/40" /> : <ChevronRight className="h-4 w-4 text-white/40" />}
          </button>
          {detailsOpen && <div className="space-y-3 px-3 pb-3 @md:px-4">{readOnly ? summaryEditor : <DesktopColumns>{summaryEditor}{attributesPanel}</DesktopColumns>}</div>}
        </section>
      </div>
    );
  }

  return (
    <div className="@container min-w-0 space-y-3">
      <DesktopColumns>
        {identity}
        {summaryEditor}
      </DesktopColumns>
      {attributesPanel}
    </div>
  );
}

function ProfileSummaryEditor({ target, profile, saving, error, draft, setDraft }: {
  target: ProfileTarget;
  profile: ProfileDetail;
  saving: boolean;
  error?: string;
  draft: string | null;
  setDraft: (draft: string | null) => void;
}) {
  const client = useQueryClient();
  const rebuild = useMutation({
    mutationFn: () => regenerateProfileSummary(target.type, target.id),
    onSuccess: () => client.invalidateQueries({ queryKey: profileEditorKey(target), exact: true }),
  });
  return <ProfileSummaryCard
    summary={draft === null ? profile.summary ?? null : undefined} updatedAt={profile.summary_updated_at}
    rebuilding={rebuild.isPending} rebuildDisabled={saving || draft !== null}
    rebuildMessage={rebuild.error?.message ?? (rebuild.isSuccess ? "Profile summary regenerated." : null)} rebuildError={rebuild.isError}
    onRebuild={() => rebuild.mutate()}
  >
    {target.type === "user" && (draft === null ? (
      <Button size="sm" className="min-h-11" disabled={saving || rebuild.isPending} onClick={() => setDraft(profile.summary ?? "")}>Edit summary</Button>
    ) : (
      <div className="space-y-2">
        <label className="block text-body text-white/85">Summary
          <Textarea className="mt-1" rows={6} value={draft} disabled={saving} onChange={(event) => setDraft(event.target.value)} />
        </label>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" className="min-h-11" disabled={saving} onClick={() => setDraft(null)}>Cancel</Button>
        </div>
        {error && <p role="alert" className="text-body text-red-300">{error}</p>}
      </div>
    ))}
  </ProfileSummaryCard>;
}
