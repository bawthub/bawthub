"use client";

import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Input, Textarea } from "@/lib/ui";
import IdentityColorPicker from "@/app/_components/IdentityColorPicker";
import { LivePortraitEditor } from "@/app/avatar/live/LivePortraitEditor";
import { useLiveRefresh } from "@/app/notifications/liveRefresh";
import { toolsApi, type ProfileDetail } from "@/app/tools/api";
import { profileEditorKey, readProfile, useSaveProfileFields, type ProfileTarget } from "@/app/tools/profileEditorApi";
import { regenerateUserSummary } from "../settings/profile/profileSummaryApi";
import { ProfileAvatarEditor } from "./ProfileAvatarEditor";
import ProfileAttributesPanel from "./ProfileAttributesPanel";
import ProfileSummaryCard from "./ProfileSummaryCard";
import DesktopColumns from "../_components/DesktopColumns";

const card = "min-w-0 space-y-3 rounded-2xl border border-white/10 bg-white/[0.03] p-3 @md:p-4";
const detailsFields = ["display_name", "avatar", "description", "email"] as const;
type Draft = Partial<Record<(typeof detailsFields)[number], string>>;

/** Only one mounted editor for the selected record. A tab switch can retain
 * drafts; selecting a different record must not attach its data to them. */
export default function ProfileEditor({ target, self = false }: { target: ProfileTarget; self?: boolean }) {
  return <ProfileEditorForRecord key={`${target.type}:${target.id}`} target={target} self={self} />;
}

function ProfileEditorForRecord({ target, self }: { target: ProfileTarget; self: boolean }) {
  const client = useQueryClient();
  const queryKey = profileEditorKey(target);
  const profile = useQuery({ queryKey, queryFn: () => readProfile(target), retry: false });
  const save = useSaveProfileFields(target);
  const [draft, setDraft] = useState<Draft>({});
  const [notice, setNotice] = useState<string | null>(null);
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
  const attributes = useMutation({
    mutationFn: async (operation: () => Promise<unknown>) => { await operation(); },
    onSuccess: () => refresh(),
  });

  async function update(fields: Parameters<typeof save.mutateAsync>[0], done: () => void, message: string) {
    setNotice(null);
    try {
      await save.mutateAsync(fields);
      done();
      setNotice(message);
    } catch { /* The shared mutation error is shown next to the affected section. */ }
  }

  if (!saved) return profile.isError ? (
    <div className={card} role="alert">
      <p>Could not load this profile: {profile.error.message}</p>
      <Button size="sm" onClick={() => void profile.refetch()}>Try again</Button>
    </div>
  ) : <p className={card} role="status">Loading profile…</p>;

  const error = save.error;
  const summaryError = save.variables?.summary !== undefined;
  // The editor is its own size container, so its desktop layout holds on
  // every page that embeds it (Bots, Users).
  return (
    <div className="@container min-w-0 space-y-3">
      <DesktopColumns>
      <section className={card} aria-label="Profile identity">
        <h2 className="text-reading font-semibold text-white">Profile identity</h2>
        <fieldset disabled={save.isPending} className="m-0 min-w-0 space-y-3 border-0 p-0">
          <div className="grid min-w-0 gap-3 @[38rem]:grid-cols-[auto_minmax(0,1fr)] @[38rem]:items-start">
            <ProfileAvatarEditor
              entityType={target.type} color={saved.color} avatar={value("avatar")}
              avatarRender={value("avatar") === (saved.avatar ?? "") ? saved.avatar_render : undefined}
              onChange={(next) => set("avatar", next)}
            />
            <div className="min-w-0 space-y-3">
              <p className="break-all font-mono text-caption text-white/65">{target.id}</p>
              <label className="block text-body text-white/85">
                Display name
                <Input className="mt-1 min-h-11" value={value("display_name")} onChange={(event) => set("display_name", event.target.value)} />
              </label>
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
          <Button className="min-h-11" disabled={!Object.keys(patch).length || save.isPending}
            onClick={() => void update(patch, () => setDraft({}), "Profile saved.")}>Save profile</Button>
        </fieldset>
        <IdentityColorPicker
          value={saved.color} previewLabel={saved.display_name || target.id} label="Chat identity color" collapsible
          disabled={save.isPending} saving={save.isPending && save.variables?.color !== undefined}
          onSave={(color) => update({ color }, () => {}, "Color updated.")}
        />
        {target.type === "bot" && <LivePortraitEditor slug={target.id} />}
        {error && !summaryError && <p role="alert" className="text-body text-red-300">{error.message}</p>}
        {notice && <p role="status" className="text-body text-emerald-200">{notice}</p>}
        {profile.isRefetchError && <p role="alert" className="text-body text-red-300">Could not refresh this profile. <button type="button" className="underline" onClick={() => void profile.refetch()}>Retry</button></p>}
      </section>

      <ProfileSummaryEditor
        target={target} self={self} profile={saved}
        saving={save.isPending} error={summaryError ? error?.message : undefined}
        onSave={(summary, done) => update({ summary }, done, "Summary saved.")}
      />
      </DesktopColumns>
      <ProfileAttributesPanel
        attributes={(saved.attributes ?? []).flatMap((row) => typeof row.id === "number" ? [{
          ...row, id: row.id, source: row.source ?? undefined, created_at: row.created_at ?? undefined, updated_at: row.updated_at ?? undefined,
        }] : [])}
        saving={attributes.isPending}
        onAdd={(input) => attributes.mutateAsync(() => toolsApi.upsertProfileAttribute({ ...input, entity_type: target.type, entity_id: target.id, source: "explicit" }))}
        onUpdate={(id, next) => attributes.mutateAsync(() => toolsApi.updateProfileAttribute(id, { value: next }))}
        onDelete={(id) => attributes.mutateAsync(() => toolsApi.deleteProfileAttribute(id))}
      />
    </div>
  );
}

function ProfileSummaryEditor({ target, self, profile, saving, error, onSave }: {
  target: ProfileTarget;
  self: boolean;
  profile: ProfileDetail;
  saving: boolean;
  error?: string;
  onSave: (summary: string, done: () => void) => Promise<void>;
}) {
  const client = useQueryClient();
  const [draft, setDraft] = useState<string | null>(null);
  // The existing rebuild job can outlive this view. Stop checking its receipt
  // when the selected record goes away; do not cancel a submitted job.
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const rebuild = useMutation({
    mutationFn: async () => {
      if (self && target.type === "user") {
        await regenerateUserSummary(target.id);
        return "Profile summary regenerated.";
      }
      const { task_id } = await toolsApi.rebuildProfile(target.type, target.id);
      for (let attempt = 0; attempt < 60; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        if (!mounted.current) return null;
        const status = await toolsApi.getProfileRebuildStatus(task_id);
        if (status.status === "completed") {
          if (status.result?.error) throw new Error(status.result.error);
          return status.result?.attributes_before === 0
            ? "No saved attributes to build a summary from. Add attributes first."
            : "Profile summary rebuilt from saved attributes.";
        }
        if (status.status === "failed") throw new Error(status.error || "Profile rebuild failed");
      }
      return "Rebuild is still running. Refresh this profile to check the result.";
    },
    onSuccess: () => client.invalidateQueries({ queryKey: profileEditorKey(target), exact: true }),
  });
  return <ProfileSummaryCard
    summary={draft === null ? profile.summary ?? null : undefined} updatedAt={profile.summary_updated_at}
    rebuilding={rebuild.isPending} rebuildDisabled={saving || draft !== null}
    rebuildMessage={rebuild.error?.message ?? rebuild.data ?? null} rebuildError={rebuild.isError}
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
          <Button className="min-h-11" disabled={saving || draft === (profile.summary ?? "")}
            onClick={() => void onSave(draft, () => setDraft(null))}>Save summary</Button>
          <Button variant="ghost" className="min-h-11" disabled={saving} onClick={() => setDraft(null)}>Cancel</Button>
        </div>
        {error && <p role="alert" className="text-body text-red-300">{error}</p>}
      </div>
    ))}
  </ProfileSummaryCard>;
}
