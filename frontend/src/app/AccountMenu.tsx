"use client";

import { SwitchTrack } from "@/lib/ui/Switch";
import { peekBootAuth } from "@/lib/auth/bootAuth";
import { usePathname, useRouter } from "@/lib/routing";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import AnchoredPopover from "@/lib/ui/AnchoredPopover";
import { useQuery } from "@tanstack/react-query";
import { Bug, List, LogOut, Maximize2, Feather, MessagesSquare, Settings2, UserCircle2 } from "lucide-react";
import { usePreferences } from "@/lib/preferences";
import { useDeviceFullscreen, useFullscreenSupported } from "@/lib/deviceFullscreen";
import { useLiteMode } from "@/app/chat/stream/liteMode";
import { useBotMessages } from "@/lib/notifications/botMessages";
import { useAppStore } from "@/lib/useAppStore";
import {
  clearSelection,
  fetchUserProfiles,
  isAuthenticatedSession,
  requireUserSelection,
  selectUserById,
  type UserProfileSummary,
} from "@/lib/selectedUser";
import { sessionsEnabled } from "@/lib/auth/signInState";
import { signOut } from "@/lib/auth/authClient";
import { dropDeviceSubscription } from "@/lib/notifications/webPush";
import { notify } from "@/lib/notifications/notify";
import { notifyRequestFailure } from "@/lib/notifications/notifyRequestFailure";
import { useDebugLogStore } from "@/lib/clientConsoleLog";
import { buildDestinationHref, destinationByKey } from "@/lib/navigation/catalog";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";
import { emitAppEvent } from "@/lib/appEvents";

const PROFILE_DESTINATION_HREF = requiredDestinationHref("settings.profile");
const SYSTEM_DESTINATION_HREF = requiredDestinationHref("ops.system");

function requiredDestinationHref(key: string): string {
  const destination = destinationByKey(key);
  const href = destination ? buildDestinationHref(destination) : null;
  if (!href) throw new Error(`Navigation destination ${key} is unavailable`);
  return href;
}

/** The profile button in the top bar and its menu: who you are, switching user, device switches, sign out. */
export default function AccountMenu() {
  const pathname = usePathname();
  const router = useRouter();
  const prefs = usePreferences();
  const setSelectedBotStore = useAppStore((s) => s.setSelectedBot);
  const selectedUser = useAppStore((s) => s.selectedUser);
  const [authDisplayName, setAuthDisplayName] = useState<string | null>(null);
  const [authEmail, setAuthEmail] = useState<string | null>(null);
  // Signed in through the identity proxy: the server binds every request to
  // that actor, so there is nothing to switch (TASK-1337). UserGate settles
  // this before the app mounts, so it is stable for the page's lifetime.
  const authenticated = isAuthenticatedSession();
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);

  // List of all `entity_type=user` profiles in llm-bawt — populates the user
  // switcher in the account menu. Only fetched while the menu is open so we
  // don't waste a request on every page load. Cached for 60s afterwards.
  const { data: availableUsers = [] } = useQuery<UserProfileSummary[]>({
    queryKey: ["available-users"],
    enabled: open && !authenticated,
    staleTime: 60_000,
    queryFn: () => fetchUserProfiles(),
  });

  // Switching goes through the same live validator as the gate: a user that
  // was deleted since the list loaded is refused and the gate reopens.
  const handleSelectUser = useCallback(
    async (entityId: string) => {
      setOpen(false);
      if (!entityId || entityId === selectedUser) return;
      try {
        const profile = await selectUserById(entityId);
        if (!profile) requireUserSelection();
      } catch (err) {
        notifyRequestFailure(err, "Couldn't switch users", {
          title: "Switch user",
          dedupeKey: "switch-user-failed",
        });
      }
    },
    [selectedUser],
  );

  // Identity details for the account menu. Who the app acts as is owned by
  // UserGate + src/lib/selectedUser.ts; this only labels the menu.
  const fetchAuthUser = useEffectEvent(async () => {
    try {
      // TASK-3197: SignInGate's load probe already read this; reuse it.
      let data: Record<string, unknown> | null = peekBootAuth();
      if (!data) {
        const res = await fetch("/api/chat/auth");
        if (!res.ok) return;
        data = await res.json();
      }
      if (!data) return;
      const displayName = typeof data.display_name === "string" ? data.display_name.trim() : "";
      const email = typeof data.email === "string" ? data.email : null;
      if (displayName) setAuthDisplayName(displayName);
      if (email) setAuthEmail(email);
    } catch {
      // noop
    }
  });
  useEffect(() => {
    queueMicrotask(() => void fetchAuthUser());
  }, []);

  // Close when the page changes. Diff during render so we don't
  // fire react-hooks/set-state-in-effect.
  const [prevPathname, setPrevPathname] = useState(pathname);
  if (prevPathname !== pathname) {
    setPrevPathname(pathname);
    setOpen(false);
  }

  const accountLabel =
    authDisplayName?.trim() ||
    authEmail?.split("@")[0]?.trim() ||
    selectedUser.trim() ||
    "Account";
  const accountInitial = accountLabel.charAt(0).toUpperCase() || "A";

  const openUserMenuRoute = useCallback((href: string) => {
    setOpen(false);
    router.push(href);
  }, [router]);

  const [isFullscreen, toggleFullscreen] = useDeviceFullscreen();
  const canFullscreen = useFullscreenSupported();
  const [liteMode, setLiteMode] = useLiteMode();
  const [botMessages, setBotMessages] = useBotMessages();

  const openDebugPanel = useDebugLogStore((s) => s.setPanelOpen);
  const handleOpenDebug = useCallback(() => {
    setOpen(false);
    openDebugPanel(true);
  }, [openDebugPanel]);
  const handleOpenEvents = useCallback(() => {
    setOpen(false);
    emitAppEvent("app:open-event-log");
  }, []);

  const handleLogout = useCallback(() => {
    setOpen(false);

    const proxied = isAuthenticatedSession();
    prefs.remove(ACCOUNT_PREF_KEYS.selectedBot);
    const forgetUser = () => {
      clearSelection();
      setSelectedBotStore("");
      setAuthDisplayName(null);
      setAuthEmail(null);
    };

    const homeUrl = `${window.location.origin}/`;
    // BawtHub's own sign-in (TASK-1467): end the session, back to sign-in.
    if (sessionsEnabled()) {
      forgetUser();
      // A failed sign-out leaves the session alive; reloading would just show
      // the app again, so report it and stay put.
      void signOut().then(
        () => window.location.assign(homeUrl),
        (err) => notify.error(err instanceof Error ? err.message : "Couldn't sign out"),
      );
      return;
    }
    // Notifications belong to this user, so they go while the server still knows who it is.
    const letGo = dropDeviceSubscription().catch(() => undefined).then(forgetUser);
    // No sign-in on this install: the user was picked, so the page reopens on the picker.
    if (!proxied) {
      void letGo.then(() => window.location.assign(homeUrl));
      return;
    }
    const hostParts = window.location.hostname.split(".");
    const authHostname =
      hostParts.length >= 2
        ? ["auth", ...hostParts.slice(1)].join(".")
        : window.location.hostname;
    const oauthBase = `${window.location.protocol}//${authHostname}`;
    void letGo.then(() => window.location.assign(`${oauthBase}/oauth2/sign_out?rd=${encodeURIComponent(homeUrl)}`));
  }, [prefs, setSelectedBotStore]);

  return (
    <div className="relative inline-flex flex-shrink-0 items-center justify-center">
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((was) => !was)}
        className="inline-flex cursor-pointer items-center rounded-lg p-0.5"
        style={{
          background: "linear-gradient(135deg, rgba(244,114,182,0.14), rgba(168,85,247,0.08))",
          boxShadow: "inset 0 0 0 1px rgba(244,114,182,0.12)",
          transition: "all 0.25s ease",
        }}
      >
        <span
          className="inline-flex h-6 w-6 items-center justify-center rounded-full text-caption font-semibold"
          style={{
            color: "#fbcfe8",
            background: "radial-gradient(circle at 30% 30%, rgba(244,114,182,0.45), rgba(168,85,247,0.22) 58%, rgba(17,24,39,0.24) 100%)",
            boxShadow: "0 0 12px rgba(244,114,182,0.2)",
          }}
        >
          {accountInitial}
        </span>
      </button>
      <AnchoredPopover open={open} onClose={() => setOpen(false)} anchorRef={buttonRef} align="right" offset={8}
        className="min-w-[220px] overscroll-contain rounded-xl border border-cyan-200/20 p-1.5 text-caption text-white/85 shadow-xl backdrop-blur-xl"
        style={{
              background:
                "radial-gradient(120% 180% at 20% 0%, rgba(244,114,182,0.08), transparent 36%), radial-gradient(95% 130% at 82% 100%, rgba(0,240,255,0.05), transparent 42%), linear-gradient(180deg, rgba(5,5,15,0.96) 0%, rgba(16,8,42,0.86) 100%)",
              boxShadow:
                "inset 0 1px 0 rgba(255,255,255,0.08), inset 0 0 0 1px rgba(15,23,42,0.64), 0 16px 36px rgba(2,6,23,0.52)",
            }}
          >
            <div className="rounded-xl border border-white/8 px-2.5 py-2">
              <div className="flex items-center gap-2">
                <span
                  className="inline-flex h-7 w-7 items-center justify-center rounded-full text-caption font-semibold"
                  style={{
                    color: "#fbcfe8",
                    background: "radial-gradient(circle at 30% 30%, rgba(244,114,182,0.45), rgba(168,85,247,0.22) 58%, rgba(17,24,39,0.24) 100%)",
                  }}
                >
                  {accountInitial}
                </span>
                <div className="min-w-0">
                  <div className="text-caption font-semibold uppercase tracking-[0.12em] text-white/42">Signed In</div>
                  <div className="truncate text-label font-medium text-white/92">{accountLabel}</div>
                </div>
              </div>
              <div className="mt-2 text-caption font-semibold uppercase tracking-[0.12em] text-white/38">User ID</div>
              <div className="mt-0.5 truncate text-caption text-white/78">{selectedUser || "Unknown"}</div>
            </div>
            {authEmail ? (
              <>
                <div className="mt-2 px-1 text-caption font-semibold uppercase tracking-[0.12em] text-white/38">Email</div>
                <div className="mt-0.5 px-1 truncate text-caption text-white/78">{authEmail}</div>
              </>
            ) : null}
            {!authenticated && availableUsers.length > 0 ? (
              <div className="mt-2.5 border-t border-white/10 pt-1.5">
                <div className="px-1 text-caption font-semibold uppercase tracking-[0.12em] text-white/38">
                  Switch User
                </div>
                <div className="mt-1 flex max-h-56 flex-col gap-0.5 overflow-y-auto pr-0.5">
                  {availableUsers.map((profile) => {
                    const isActive = profile.id === selectedUser;
                    const initial = profile.displayName.slice(0, 1).toUpperCase();
                    return (
                      <button
                        key={profile.id}
                        type="button"
                        onClick={() => void handleSelectUser(profile.id)}
                        className={`flex items-center gap-2 rounded-lg border px-2 py-1.5 text-left transition-all ${
                          isActive
                            ? "border-cyan-300/30 bg-cyan-500/[0.08] text-white"
                            : "border-transparent text-white/80 hover:border-white/10 hover:bg-white/[0.04] hover:text-white"
                        }`}
                      >
                        <span
                          className="inline-flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full text-caption font-semibold"
                          style={{
                            color: isActive ? "#a5f3fc" : "#cbd5f5",
                            background: isActive
                              ? "radial-gradient(circle at 30% 30%, rgba(34,211,238,0.45), rgba(99,102,241,0.22) 60%, rgba(17,24,39,0.24) 100%)"
                              : "radial-gradient(circle at 30% 30%, rgba(148,163,184,0.32), rgba(71,85,105,0.18) 58%, rgba(17,24,39,0.24) 100%)",
                          }}
                        >
                          {initial}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-label font-medium">
                            {profile.displayName}
                          </span>
                          <span className="block truncate text-caption text-white/50">
                            {profile.id}
                            {profile.email ? ` · ${profile.email}` : ""}
                          </span>
                        </span>
                        {isActive ? (
                          <span className="text-caption font-semibold uppercase tracking-[0.12em] text-cyan-200/80">
                            Active
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}
            <div className="mt-2.5 flex flex-col gap-1 border-t border-white/10 pt-1.5">
              <button
                type="button"
                onClick={() => openUserMenuRoute(PROFILE_DESTINATION_HREF)}
                className="inline-flex items-center gap-2 rounded-xl border border-transparent px-2 py-1.5 text-left text-label text-white/85 transition-all hover:border-white/8 hover:bg-white/[0.04] hover:text-white"
              >
                <UserCircle2 className="h-4 w-4 text-rose-200/80" />
                <span>Profile</span>
              </button>
              <button
                type="button"
                onClick={() => openUserMenuRoute(SYSTEM_DESTINATION_HREF)}
                className="inline-flex items-center gap-2 rounded-xl border border-transparent px-2 py-1.5 text-left text-label text-white/85 transition-all hover:border-white/8 hover:bg-white/[0.04] hover:text-white"
              >
                <Settings2 className="h-4 w-4 text-cyan-200/80" />
                <span>System</span>
              </button>
              {canFullscreen ? (
                <button
                  type="button"
                  role="switch"
                  aria-checked={isFullscreen}
                  onClick={toggleFullscreen}
                  className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-transparent px-2 py-1.5 text-left text-label text-white/85 transition-all hover:border-white/8 hover:bg-white/[0.04] hover:text-white focus-visible:outline-2 focus-visible:outline-sky-300"
                >
                  <Maximize2 className="h-4 w-4 text-emerald-200/80" />
                  <span className="flex-1">Full screen</span>
                  <SwitchTrack on={isFullscreen} />
                </button>
              ) : null}
              <button
                type="button"
                role="switch"
                aria-checked={liteMode}
                onClick={() => setLiteMode(!liteMode)}
                title="Stream live replies only for the chats on screen. Other bots keep busy and unread dots and approval prompts."
                className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-transparent px-2 py-1.5 text-left text-label text-white/85 transition-all hover:border-white/8 hover:bg-white/[0.04] hover:text-white focus-visible:outline-2 focus-visible:outline-sky-300"
              >
                <Feather className="h-4 w-4 text-emerald-200/80" />
                <span className="flex-1">Lite mode</span>
                <SwitchTrack on={liteMode} />
              </button>
              <button
                type="button"
                role="switch"
                aria-checked={botMessages}
                onClick={() => setBotMessages(!botMessages)}
                title="Show messages between bots over the top bar. Off by itself while an avatar or a full-screen page is up. They stay in Events either way."
                className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-transparent px-2 py-1.5 text-left text-label text-white/85 transition-all hover:border-white/8 hover:bg-white/[0.04] hover:text-white focus-visible:outline-2 focus-visible:outline-sky-300"
              >
                <MessagesSquare className="h-4 w-4 text-emerald-200/80" />
                <span className="flex-1">Bot messages</span>
                <SwitchTrack on={botMessages} />
              </button>
              <button
                type="button"
                onClick={handleOpenEvents}
                className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-transparent px-2 py-1.5 text-left text-label text-white/85 transition-all hover:border-white/8 hover:bg-white/[0.04] hover:text-white focus-visible:outline-2 focus-visible:outline-sky-300"
              >
                <List className="h-4 w-4 text-sky-200/80" />
                <span>Events</span>
              </button>
              <button
                type="button"
                onClick={handleOpenDebug}
                className="inline-flex items-center gap-2 rounded-xl border border-transparent px-2 py-1.5 text-left text-label text-white/85 transition-all hover:border-white/8 hover:bg-white/[0.04] hover:text-white"
              >
                <Bug className="h-4 w-4 text-rose-200/80" />
                <span>Debug</span>
              </button>
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="inline-flex items-center gap-2 rounded-xl border border-transparent px-2 py-1.5 text-left text-label text-rose-100/90 transition-all hover:border-rose-300/10 hover:bg-rose-400/[0.05] hover:text-rose-50"
              >
                <LogOut className="h-4 w-4 text-rose-300/85" />
                <span>Sign Out</span>
              </button>
            </div>
      </AnchoredPopover>
    </div>
  );
}
