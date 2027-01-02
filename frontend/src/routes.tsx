import { lazy, Suspense } from "react";
import type { RouteObject } from "react-router-dom";
import { Outlet, useLocation } from "react-router-dom";
import { legacyRedirectTarget } from "@/lib/navigation/catalog";
import { redirect } from "@/app/routeRedirects";
import { loadOpeningChat } from "@/app/chat/LazyChatUI";
import ChatBotPage from "@/app/(app)/(fullscreen)/chat/[bot]/page";
import ChatBotLayout from "@/app/(app)/(fullscreen)/chat/[bot]/layout";

// ── Real app shell (lazy-loaded to keep initial bundle small) ────────
// AppLayoutClient provides the full provider tree + nav + shell.
// Imported via React.lazy so the heavy components (Three.js, etc)
// don't block the initial route render.
// A page that opens with a chat on screen fetches the chat with the shell.
const AppLayoutClient = lazy(
  () => Promise.all([import("@/app/(app)/AppLayoutClient"), loadOpeningChat()]).then(([shell]) => shell),
);
const SetupPage = lazy(() => import("@/app/setup/page"));
const OAuthConsentPage = lazy(() => import("@/app/oauth/consent/page"));
const DesktopSignInPage = lazy(() => import("@/app/auth/DesktopSignInPage"));
const OAuthLoginPage = lazy(() => import("@/app/oauth/login/page"));
// TASK-2951: the phone app's assistant sheet; no nav or app shell around it.

// ── Real page components (lazy-loaded per route) ─────────────────────
// Chat module — the most-used page
const ChatLayout = lazy(() => import("@/app/(app)/(fullscreen)/chat/layout"));
const ChatIndexPage = lazy(() => import("@/app/chat/ChatLandingPage"));
// These tiny route synchronizers render no chat surface. Loading them lazily
// can leave a route fallback above the independently mounted conversation.
const ChatThreadsIndexPage = lazy(() => import("@/app/(app)/(fullscreen)/chat/[bot]/threads/page"));


// Dashboard pages
const HomePage = lazy(() => import("@/app/(app)/(dashboard)/HomePage"));
const StudioPage = lazy(() => import("@/app/(app)/(dashboard)/studio/page"));
const StudioEntry = lazy(() => import("@/app/(app)/(dashboard)/studio/StudioEntry"));
const TasksPage = lazy(() => import("@/app/(app)/(dashboard)/tasks/page"));
const TasksAllPage = lazy(() => import("@/app/(app)/(dashboard)/tasks/all/page"));
const TasksProjectsPage = lazy(() => import("@/app/(app)/(dashboard)/tasks/projects/page"));
const TasksBoardPage = lazy(() => import("@/app/(app)/(dashboard)/tasks/board/page"));
const TasksRetroPage = lazy(() => import("@/app/(app)/(dashboard)/tasks/retro/page"));
const TasksReleasesPage = lazy(() => import("@/app/(app)/(dashboard)/tasks/releases/page"));
const TasksQueuePage = lazy(() => import("@/app/(app)/(dashboard)/tasks/queue/page"));
const ToolsReportsPage = lazy(() => import("@/app/(app)/(dashboard)/tools/reports/page"));
const ToolsSchedulesPage = lazy(() => import("@/app/(app)/(dashboard)/tools/schedules/page"));
const ToolsCampusPage = lazy(() => import("@/app/(app)/(dashboard)/tools/campus/page"));
const ToolsGovernancePage = lazy(() => import("@/app/(app)/(dashboard)/tools/approvals/page"));
const ToolsAvatarAnimationsPage = lazy(() => import("@/app/(app)/(dashboard)/tools/avatar/animations/page"));
const ToolsBotsPage = lazy(() => import("@/app/(app)/(dashboard)/tools/bots/page"));
const ToolsBotTagsPage = lazy(() => import("@/app/(app)/(dashboard)/tools/bot-tags/page"));
const ToolsSkillsPage = lazy(() => import("@/app/(app)/(dashboard)/tools/skills/page"));
const ToolsChatPage = lazy(() => import("@/app/(app)/(dashboard)/tools/chat/page"));
const PlaygroundPage = lazy(() => import("@/app/(app)/(dashboard)/playground/page"));
const ToolsDockerPage = lazy(() => import("@/app/(app)/(dashboard)/tools/docker/page"));
const ToolsMemoryPage = lazy(() => import("@/app/(app)/(dashboard)/tools/memory/page"));
const ToolsMediaPage = lazy(() => import("@/app/(app)/(dashboard)/tools/media/page"));
const ToolsUsersPage = lazy(() => import("@/app/(app)/(dashboard)/tools/users/page"));
const YouProfileRoute = lazy(() => import("@/app/(app)/(dashboard)/tools/users/page").then((module) => ({ default: module.YouProfileRoute })));
const ToolsPromptsPage = lazy(() => import("@/app/(app)/(dashboard)/tools/prompts/page"));
const ToolsBugReportsPage = lazy(() => import("@/app/(app)/(dashboard)/tools/bug-reports/page"));
const ToolsRawPage = lazy(() => import("@/app/tools/RawApiPage"));
const ToolsTtsPage = lazy(() => import("@/app/(app)/(dashboard)/tools/tts/page"));
const ToolsVoiceMixerPage = lazy(() => import("@/app/(app)/(dashboard)/tools/tts/VoiceMixerPage"));
const ToolsTurnLogsPage = lazy(() => import("@/app/(app)/(dashboard)/tools/turn-logs/page"));
const ToolsSettingsPage = lazy(() => import("@/app/(app)/(dashboard)/tools/settings/page"));
const ToolsIntegrationsPage = lazy(() => import("@/app/integrations/IntegrationConnections"));
const ToolsIntegrationDetailPage = lazy(() => import("@/app/integrations/IntegrationDetailPage"));
const ToolsSettingsAppearancePage = lazy(() => import("@/app/(app)/(dashboard)/tools/settings/appearance/page"));
const ToolsSettingsAutomationPage = lazy(() => import("@/app/(app)/(dashboard)/tools/settings/automation/page"));
const ToolsSettingsModelsPage = lazy(() => import("@/app/(app)/(dashboard)/tools/settings/models/page"));
const ToolsSettingsQuotasPage = lazy(() => import("@/app/(app)/(dashboard)/tools/settings/quotas/page"));
const ToolsSettingsGuidancePage = lazy(() => import("@/app/(app)/(dashboard)/tools/settings/guidance/page"));
const ToolsSettingsSearchPage = lazy(() => import("@/app/(app)/(dashboard)/tools/settings/search/page"));
const ToolsSettingsSystemPage = lazy(() => import("@/app/(app)/(dashboard)/tools/settings/system/page"));
const ToolsSettingsTuningPage = lazy(() => import("@/app/(app)/(dashboard)/tools/settings/tuning/page"));
const ToolsSettingsComputerAccessPage = lazy(() => import("@/app/(app)/(dashboard)/tools/settings/computer-access/page"));
const ToolsSettingsHostAccessPage = lazy(() => import("@/app/(app)/(dashboard)/tools/settings/host-access/page"));
const ToolsSettingsHelperPcsPage = lazy(() => import("@/app/(app)/(dashboard)/tools/settings/helper-pcs/page"));
const StartPage = lazy(() => import("@/app/start/page"));
const ToolsSettingsPhoneAppPage = lazy(() => import("@/app/(app)/(dashboard)/tools/settings/phone-app/page"));
const ToolsSettingsSecretsPage = lazy(() => import("@/app/(app)/(dashboard)/tools/settings/secrets/page"));
const ToolsSettingsNameServicePage = lazy(() => import("@/app/(app)/(dashboard)/tools/settings/name-service/page"));
const ToolsSettingsUpdatesPage = lazy(() => import("@/app/(app)/(dashboard)/tools/settings/updates/page"));
const ToolsSettingsMcpServersPage = lazy(() => import("@/app/(app)/(dashboard)/tools/settings/mcp-servers/page"));
const ToolsSettingsContextPage = lazy(() => import("@/app/(app)/(dashboard)/tools/settings/context/page"));
const ToolsSettingsNavigationPage = lazy(() => import("@/app/(app)/(dashboard)/tools/settings/navigation/page"));

// Dashboard section layouts (render the secondary sub-nav / rail).
// Each is a Next.js-style layout that takes `children`; wired as
// <Layout><Outlet /></Layout>, same as ChatLayout below.
const TasksLayout = lazy(() => import("@/app/(app)/(dashboard)/tasks/layout"));
const ToolsLayout = lazy(() => import("@/app/(app)/(dashboard)/tools/layout"));
const ReposLayout = lazy(() => import("@/app/(app)/(dashboard)/repos/layout"));
const ReposPage = lazy(() => import("@/app/(app)/(dashboard)/repos/page"));
const ReposFilesPage = lazy(() => import("@/app/(app)/(dashboard)/repos/files/page"));
// TASK-914: dev-only continuous diff fixture (never registered in prod builds).
const DiffFixturePage = import.meta.env.DEV
  ? lazy(() => import("@/app/diffs/dev/DiffFixturePage"))
  : null;
const ToolsSettingsLayout = lazy(() => import("@/app/(app)/(dashboard)/tools/settings/layout"));
const StudioLayout = lazy(() => import("@/app/(app)/(dashboard)/studio/layout"));

// Fullscreen pages
const AvatarBotPage = lazy(() => import("@/app/(app)/(fullscreen)/avatar/[bot]/page"));

// Standalone

// ── Eagerly-loaded skeletons (tiny, used as Suspense fallbacks) ─────
// These show a shimmer placeholder while the lazy-loaded layout chunk
// resolves, avoiding a blank content flash on first navigation.
import { RecoverySurface, UsablePage } from "@/lib/RecoverySurface";
import RootErrorBoundary from "@/app/RootErrorBoundary";
import FirstRunGate from "@/app/setup/FirstRunGate";
import NotFound from "@/app/not-found";
import { withTaskModalParam } from "@/app/tasks/taskModalUrl";
import { legacyProfileHref } from "@/app/(app)/(dashboard)/tools/users/profileLinks";

// ── Layout components ────────────────────────────────────────────────

/** Root layout — wraps everything. In Next.js this was layout.tsx (html/body). */
function RootLayout() {
  return <Outlet />;
}

/**
 * App layout — full provider tree + nav shell.
 * Uses the real AppLayoutClient from the Next.js codebase, resolved
 * through the next/* compatibility shims in vite.config.ts aliases.
 */
function AppLayout() {
  return (
    <FirstRunGate>
      <S startup>
        <AppLayoutClient>
          <Outlet />
        </AppLayoutClient>
      </S>
    </FirstRunGate>
  );
}

/** Dashboard layout — nav-height top padding + right-panel offset. A page with
 * no second menu or jobs row starts below the minimized bot strip (TASK-3882). */
function DashboardLayout() {
  return (
    <div
      className="relative z-0"
      data-ops-page
      style={{
        minHeight: "100dvh",
        paddingTop: "calc(var(--app-nav-height, 56px) + max(var(--app-secondary-nav-height, 0px) + var(--ops-strip-offset, 0px), var(--bot-strip-clear, 0px)) + var(--event-row-offset, 0px))",
        paddingLeft: "env(safe-area-inset-left, 0px)",
        paddingRight: "max(var(--app-bot-rail-width, 0px), env(safe-area-inset-right, 0px))",
      }}
    >
      <Outlet />
    </div>
  );
}

/** Fullscreen layout — no padding, full viewport. */
function FullscreenLayout() {
  return (
    <div className="relative z-0" style={{ height: "100%", minHeight: 0 }}>
      <Outlet />
    </div>
  );
}

/** Preserve legacy task quicklinks: the projects page with the task popup
 *  open, named in the URL (`?taskModal=`) so reload keeps it (TASK-1616 F9). */
const taskQuicklink = redirect(({ params }) =>
  `/tasks/projects${params.taskId ? withTaskModalParam("", params.taskId) : ""}`);

/** Bare /tasks opens the Board (TASK-3399). Old Relay links with a ?query
 *  (`/tasks?filter=…`) still reach the Relay, which used to live here. */
const tasksIndex = redirect(({ search, hash }) => `${search ? "/tasks/relay" : "/tasks/board"}${search}${hash}`);

/** Retired URLs (old /tools pages, /docker, /unraid) go to their catalog
 *  destination, keeping the original ?query and #hash (TASK-2174). */
const legacyPage = redirect(({ pathname, search, hash }) => legacyRedirectTarget(pathname, search, hash));

const legacyProfile = redirect(({ search }) => legacyProfileHref(new URLSearchParams(search)));

/** The voice page is retired (TASK-2428): calls run in chat, so /voice links
 *  open the bot's chat. */
const voicePage = redirect(({ params }) => (params.bot ? `/chat/${encodeURIComponent(params.bot)}` : "/chat"));

/** Keep recovery for startup and nested chat; ordinary pages wait locally. */
function S({ children, startup = false, chatRecovery = false }: {
  children: React.ReactNode;
  startup?: boolean;
  chatRecovery?: boolean;
}) {
  const location = useLocation();
  const fallback = startup || chatRecovery
    ? <RecoverySurface phase="route" />
    : <p role="status" className="px-4 py-6 text-body text-white/70">Loading page…</p>;
  return (
    <RootErrorBoundary resetKey={location.key}>
      <Suspense fallback={fallback}>
        {startup ? <UsablePage>{children}</UsablePage> : children}
      </Suspense>
    </RootErrorBoundary>
  );
}

// ── Route tree ───────────────────────────────────────────────────────

export const routes: RouteObject[] = [
  {
    element: <RootLayout />,
    children: [
      { path: "setup", element: <S startup><SetupPage /></S> },
      // TASK-2426: OAuth for MCP clients. SignInGate shows sign-in on /login
      // (the signed query rides along); once signed in, the client follows
      // the authorize redirect. TASK-3022: on a proxy-trust site the app
      // runs without a session, so /login gets one and resumes authorize.
      { path: "oauth/consent", element: <S startup><OAuthConsentPage /></S> },
      { path: "login", element: <S startup><OAuthLoginPage /></S> },
      // TASK-3949: SignInGate signs the browser in here for the desktop app.
      { path: "desktop-sign-in", element: <S startup><DesktopSignInPage /></S> },
      {
        element: <AppLayout />,
        children: [
          // ── Dashboard routes ─────────────────────────────────────
          {
            element: <DashboardLayout />,
            children: [
              // Home shows the shared menu bar too (TASK-2962); its tiles stay below.
              { index: true, element: <S startup><HomePage /></S> },
              // TASK-4073: the first report, the first task and what this install runs on.
              { path: "start", element: <S><StartPage /></S> },

              { path: "docker", ...legacyPage },

              // Repos — git working-tree viewer (TASK-634)
              // TASK-2168: Changes and Files are Repos' pages under one section bar.
              {
                path: "repos",
                element: <S><ReposLayout><Outlet /></ReposLayout></S>,
                children: [
                  { index: true, element: <S><ReposPage /></S> },
                  { path: "files", element: <S><ReposFilesPage /></S> },
                ],
              },
              ...(DiffFixturePage ? [{ path: "dev/diff-fixture", element: <S><DiffFixturePage /></S> }] : []),

              // Relay
              { path: "relay", ...legacyPage },

              // Media (was Studio). Old addresses redirect through catalog aliases.
              { path: "studio", ...legacyPage },
              { path: "studio/*", ...legacyPage },
              {
                path: "media",
                element: <S><StudioLayout><Outlet /></StudioLayout></S>,
                children: [
                  { index: true, element: <S><StudioEntry /></S> },
                  { path: ":mode", element: <S><StudioPage /></S> },
                ],
              },

              // Tasks
              {
                path: "tasks",
                element: <S><TasksLayout><Outlet /></TasksLayout></S>,
                children: [
                  // Tasks opens on the Board; the Relay has its own page (TASK-3399).
                  { index: true, ...tasksIndex },
                  { path: "relay", element: <S><TasksPage /></S> },
                  // Old deep links reach the replacement instead of rendering a blank unmatched route.
                  { path: "next", ...redirect(() => "/tasks/board") },
                  { path: "all", element: <S><TasksAllPage /></S> },
                  { path: "projects", element: <S><TasksProjectsPage /></S> },
                  { path: "board", element: <S><TasksBoardPage /></S> },
                  { path: "releases", element: <S><TasksReleasesPage /></S> },
                  { path: "usage", element: <S><TasksRetroPage /></S> },
                  { path: "retro", ...legacyPage },
                  { path: "queue", element: <S><TasksQueuePage /></S> },
                  { path: "tasks/:taskId", ...taskQuicklink },
                ],
              },

              // Bots, Ops, Settings and the pages moved out of Tools (TASK-2174).
              // Old /tools URLs reach these through catalog aliases (legacyPage).
              {
                element: <S><ToolsLayout><Outlet /></ToolsLayout></S>,
                children: [
                  {
                    path: "bots",
                    children: [
                      { index: true, element: <S><ToolsBotsPage /></S> },
                      { path: "tags", element: <S><ToolsBotTagsPage /></S> },
                      { path: "skills", element: <S><ToolsSkillsPage /></S> },
                      { path: "prompts", element: <S><ToolsPromptsPage /></S> },
                      { path: "memory", element: <S><ToolsMemoryPage /></S> },
                      { path: "profiles", ...legacyProfile },
                      { path: "campus", element: <S><ToolsCampusPage /></S> },
                      { path: "playground", ...legacyPage },
                      // TASK-2168: moved from /settings/tuning; keeps the Settings reading column.
                      { path: "tuning", element: <S><ToolsSettingsLayout><ToolsSettingsTuningPage /></ToolsSettingsLayout></S> },
                    ],
                  },
                  {
                    path: "ops",
                    children: [
                      { index: true, ...redirect(() => "/ops/approvals") },
                      { path: "approvals", element: <S><ToolsGovernancePage /></S> },
                      { path: "services", element: <S><ToolsDockerPage /></S> },
                      { path: "schedules", element: <S><ToolsSchedulesPage /></S> },
                      { path: "reports", element: <S><ToolsReportsPage /></S> },
                      { path: "automation", element: <S><ToolsSettingsAutomationPage /></S> },
                      { path: "turn-logs", element: <S><ToolsTurnLogsPage /></S> },
                      { path: "limits", element: <S><ToolsSettingsQuotasPage /></S> },
                      { path: "usage", ...legacyPage },
                      { path: "system", element: <S><ToolsSettingsSystemPage /></S> },
                      { path: "bug-reports", element: <S><ToolsBugReportsPage /></S> },
                      { path: "raw", element: <S><ToolsRawPage /></S> },
                    ],
                  },
                  {
                    path: "settings",
                    element: <S><ToolsSettingsLayout><Outlet /></ToolsSettingsLayout></S>,
                    children: [
                      { index: true, element: <S><ToolsSettingsPage /></S> },
                      { path: "you", element: <S><YouProfileRoute /></S> },
                      { path: "guidance", element: <S><ToolsSettingsGuidancePage /></S> },
                      { path: "appearance", element: <S><ToolsSettingsAppearancePage /></S> },
                      { path: "navigation", element: <S><ToolsSettingsNavigationPage /></S> },
                      { path: "models", element: <S><ToolsSettingsModelsPage /></S> },
                      { path: "integrations", element: <S><ToolsIntegrationsPage /></S> },
                      { path: "integrations/:integrationId", element: <S><ToolsIntegrationDetailPage /></S> },
                      { path: "search", element: <S><ToolsSettingsSearchPage /></S> },
                      { path: "mcp-servers", element: <S><ToolsSettingsMcpServersPage /></S> },
                      { path: "computer-access", element: <S><ToolsSettingsComputerAccessPage /></S> },
                      { path: "host-access", element: <S><ToolsSettingsHostAccessPage /></S> },
                      { path: "helper-pcs", element: <S><ToolsSettingsHelperPcsPage /></S> },
                      { path: "secrets", element: <S><ToolsSettingsSecretsPage /></S> },
                      { path: "phone-app", element: <S><ToolsSettingsPhoneAppPage /></S> },
                      { path: "updates", element: <S><ToolsSettingsUpdatesPage /></S> },
                      { path: "name-service", element: <S><ToolsSettingsNameServicePage /></S> },
                      { path: "context", element: <S><ToolsSettingsContextPage /></S> },
                      { path: "tuning", ...legacyPage },
                    ],
                  },
                  { path: "users", element: <S><ToolsUsersPage /></S> },
                  { path: "chat/history", element: <S><ToolsChatPage /></S> },
                  { path: "chat/playground", ...legacyPage },
                  { path: "voice/voices", element: <S><ToolsTtsPage /></S> },
                  { path: "voice/voices/mixer", element: <S><ToolsVoiceMixerPage /></S> },
                  { path: "avatar/animations", element: <S><ToolsAvatarAnimationsPage /></S> },
                  // Bones are mapped in the avatar's Studio (TASK-3983).
                  { path: "avatar/bones", ...legacyPage },
                  { path: "media/saved", element: <S><ToolsMediaPage /></S> },
                  { path: "media/playground", element: <S><PlaygroundPage /></S> },
                ],
              },

              // Every retired /tools URL (and /docker, /unraid) redirects through the catalog;
              // an address that never existed ends on the not-found page (TASK-4663).
              { path: "tools/profile", ...legacyProfile },
              { path: "tools/*", ...legacyPage },
              { path: "tools", ...legacyPage },
            ],
          },

          // ── Fullscreen routes ────────────────────────────────────
          {
            element: <FullscreenLayout />,
            children: [
              // Avatar: one route, so going from /avatar to a bot's address
              // keeps the page and its loaded model (TASK-3943).
              { path: "avatar/:bot?", element: <S><AvatarBotPage /></S> },

              // Chat
              {
                path: "chat",
                element: <S><ChatLayout><Outlet /></ChatLayout></S>,
                children: [
                  { index: true, element: <S chatRecovery><ChatIndexPage /></S> },
                  {
                    path: ":bot",
                    element: <S><ChatBotLayout><Outlet /></ChatBotLayout></S>,
                    children: [
                      { index: true, element: <S><ChatBotPage /></S> },
                      // Full-screen conversation index. Static segment — React
                      // Router ranks it above the dynamic `:thread` sibling, so
                      // a thread literally titled "threads" can't shadow it
                      // (TASK-254 UUID-guard also rejects non-id segments).
                      { path: "threads", element: <S chatRecovery><ChatThreadsIndexPage /></S> },
                      // Selected-thread view (TASK-254): same chat page; the
                      // `:thread` param scopes history + sends via session_id.
                      { path: ":thread", element: <S><ChatBotPage /></S> },
                    ],
                  },
                ],
              },

              // Retired voice page: old links open the bot's chat.
              { path: "voice", ...voicePage },
              { path: "voice/:bot/*", ...voicePage },
            ],
          },

          // ── Standalone (app layout only, no sub-layout) ──────────
          { path: "unraid", ...legacyPage },

          // Unknown URLs keep the app shell and show a 404 instead of a blank page.
          { path: "*", element: <NotFound /> },
        ],
      },
    ],
  },
];
