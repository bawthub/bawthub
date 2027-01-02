"use client";

import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, ChevronRight } from "lucide-react";
import { Navigate, useSearchParams } from "react-router-dom";
import { useState } from "react";
import Link from "@/lib/AppLink";
import { BotAvatar } from "@/lib/bots/BotAvatar";
import { getPalette } from "@/lib/botColorUtils";
import { useIdentityColorMap } from "@/lib/useIdentityColors";
import { passkeysEnabled, sessionsEnabled } from "@/lib/auth/signInState";
import { ViewTabPanel, ViewTabs } from "@/lib/ui/ViewTabs";
import { useAppStore } from "@/lib/useAppStore";
import { requestJson } from "@/lib/apiClient";
import { toolsApi } from "@/app/tools/api";
import { userProfilesKey } from "@/app/tools/profileEditorApi";
import LoadError from "../_components/LoadError";
import PageHeader from "../_components/PageHeader";
import ToolsPageShell from "../_components/ToolsPageShell";
import ProfileEditor from "../profile/ProfileEditor";
import PasswordSection from "../settings/profile/_components/PasswordSection";
import SignInSection from "../settings/profile/_components/SignInSection";
import ConnectedAppsSection from "../settings/profile/_components/ConnectedAppsSection";
import PersonalTokensSection from "../settings/profile/_components/PersonalTokensSection";
import SignInSecuritySection from "../settings/profile/_components/SignInSecuritySection";
import { GoogleSignInSettings } from "../settings/profile/_components/GoogleSignInSettings";
import { HomeNetworkSettings } from "../settings/profile/_components/HomeNetworkSettings";
import { OtherSignInProviders } from "../settings/profile/_components/OtherSignInProviders";
import BotInspectionSection from "../settings/profile/_components/BotInspectionSection";
import DeleteAccountSection from "../settings/profile/_components/DeleteAccountSection";
import { usersEditorHref } from "./profileLinks";

interface CurrentIdentity { entity_id: string | null; email: string | null; sign_in?: string; identity_unresolved?: boolean }

function useCurrentIdentity() {
  const selectedUser = useAppStore((state) => state.selectedUser);
  const auth = useQuery({
    queryKey: ["profile-editor-identity", selectedUser],
    queryFn: () => requestJson<CurrentIdentity>("/api/chat/auth"),
    retry: false,
  });
  const email = !auth.data?.entity_id ? auth.data?.email : null;
  const lookup = useQuery({
    queryKey: ["profile-editor-identity-email", email],
    queryFn: () => requestJson<{ entity_id: string | null }>(`/api/chat/proxy/v1/profiles/lookup?email=${encodeURIComponent(email ?? "")}`),
    enabled: Boolean(email),
    retry: false,
  });
  const legacy = auth.data?.sign_in === "off" || auth.data?.sign_in === "enroll";
  const id = auth.isError || auth.data?.identity_unresolved ? null : auth.data?.entity_id
    ?? (email ? (lookup.isError ? null : lookup.data?.entity_id) : legacy ? selectedUser : null) ?? null;
  return {
    id: id || null,
    email: auth.data?.email ?? null,
    waiting: auth.isPending || (Boolean(email) && lookup.isPending),
    failed: auth.error ? auth : lookup.error ? lookup : null,
  };
}

const userTabs = [{ key: "profile", label: "Profile" }, { key: "account", label: "Account" }] as const;
const tabsId = "user-editor";
const backClass = "inline-flex min-h-11 items-center gap-2 rounded-lg px-2 text-body text-cyan-200 hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-cyan-300";

// The You shortcut only resolves identity. It has no fields of its own, and
// replaces itself so Back to Users is the same link in either entry flow.
export function YouProfileRoute() {
  const identity = useCurrentIdentity();
  if (identity.id) return <Navigate to={usersEditorHref(identity.id)} replace />;
  return <ToolsPageShell header={<PageHeader title="Users" />}>
    <Link href="/users" className={backClass}><ArrowLeft size={16} aria-hidden /> Back to Users</Link>
    {identity.waiting ? <p role="status">Opening your profile…</p>
      : identity.failed ? <LoadError what="Your user details" load={identity.failed} />
      : <p role="status">Sign in or choose your user to open your profile.</p>}
  </ToolsPageShell>;
}

export default function UsersPage() {
  const [search, setSearch] = useSearchParams();
  const id = search.get("user")?.trim() ?? "";
  const identity = useCurrentIdentity();
  const self = Boolean(id && id === identity.id);
  const tab = self && search.get("tab") === "account" ? "account" : "profile";

  // Once opened it stays, like the profile, so switching tabs keeps what was typed.
  const [accountOpened, setAccountOpened] = useState(tab === "account");
  if (tab === "account" && !accountOpened) setAccountOpened(true);

  return <ToolsPageShell
    header={<PageHeader title="Users" description={id ? "Edit this user's profile" : "Choose a user to edit their profile"}
      statusBar={<Link href="/bots" className={backClass}>Bots</Link>} />}
    contentClassName="block" mainClassName="space-y-3"
  >
    {id ? <>
      <Link href="/users" className={backClass}><ArrowLeft size={16} aria-hidden /> Back to Users</Link>
      <ViewTabs label="User settings" idBase={tabsId} items={self ? userTabs : userTabs.slice(0, 1)} value={tab}
        onChange={(next) => setSearch((previous) => {
          const params = new URLSearchParams(previous);
          if (next === "profile") params.delete("tab");
          else params.set("tab", next);
          return params;
        }, { replace: true })} />
      <ViewTabPanel idBase={tabsId} value={tab}>
        <div hidden={tab !== "profile"}><ProfileEditor target={{ type: "user", id }} /></div>
        {self && accountOpened && <div hidden={tab !== "account"} className="space-y-3">
          {sessionsEnabled() && <PasswordSection email={identity.email} />}
          {passkeysEnabled() && <SignInSection enrollOnly={!sessionsEnabled()} />}
          {sessionsEnabled() && <ConnectedAppsSection />}
          {passkeysEnabled() && <PersonalTokensSection />}
          <SignInSecuritySection />
          <GoogleSignInSettings />
          <div className="@container">
            <div className="grid min-w-0 items-start gap-3 @[64rem]:grid-cols-2 [&>*]:min-w-0 [&>*:only-child]:col-span-full">
              <HomeNetworkSettings />
              <OtherSignInProviders />
            </div>
          </div>
          {sessionsEnabled() && <BotInspectionSection key={id} profileId={id} />}
          <DeleteAccountSection key={`delete-${id}`} userId={id} email={identity.email} />
        </div>}
      </ViewTabPanel>
    </> : <UserList selfId={identity.id} />}
  </ToolsPageShell>;
}

function UserList({ selfId }: { selfId: string | null }) {
  const users = useQuery({ queryKey: userProfilesKey, queryFn: () => toolsApi.getProfiles("user"), retry: false });
  const colors = useIdentityColorMap();
  if (users.isPending) return <p role="status">Loading users…</p>;
  if (!users.data) return <LoadError what="Users" load={users} />;
  const profiles = [...users.data.profiles].filter((row) => row.entity_type === "user").sort((a, b) =>
    (a.display_name || a.entity_id).localeCompare(b.display_name || b.entity_id));
  if (!profiles.length) return <p>No user profiles are available.</p>;
  return <><LoadError what="Users" load={users} /><ul className="grid min-w-0 gap-2 @[32rem]:grid-cols-2">
    {profiles.map((user) => <li key={user.entity_id} className="min-w-0">
      <Link href={usersEditorHref(user.entity_id)} className="flex min-h-16 min-w-0 items-center gap-3 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 hover:border-cyan-300/45 focus-visible:ring-2 focus-visible:ring-cyan-300">
        <BotAvatar avatar={user.avatar} avatarRender={user.avatar_render} entityType="user" palette={getPalette(colors, user.color)} size="row" />
        <span className="min-w-0 flex-1">
          <span className="block break-words text-body font-semibold">{user.display_name || user.entity_id}{selfId === user.entity_id ? " (you)" : ""}</span>
          <span className="block break-all font-mono text-caption text-white/65">{user.entity_id}</span>
        </span>
        <ChevronRight className="shrink-0 text-white/65" size={18} aria-hidden />
      </Link>
    </li>)}
  </ul></>;
}
