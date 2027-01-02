import { lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { claimEntryMount } from "@/lib/devEntryGuard";
import { useRoutes } from "react-router-dom";
import { AppRouter } from "@/lib/AppRouter";
import { NavigationGuards } from "@/lib/navigationGuard";
import { ConfirmHost } from "@/lib/ui/confirmAction";
import { QueryClient, QueryClientProvider, focusManager } from "@tanstack/react-query";
import { routes } from "./routes";
import { bindQueryFocusToResync } from "./lib/appResync";
import { BUILD_ID } from "./lib/buildId";
import { useVersionGate } from "./app/useVersionGate";
import RootErrorBoundary from "./app/RootErrorBoundary";
import { registerShareTargetWorker } from "./app/chat/sharedImages";
import { installPressFeedback } from "./lib/pressFeedback";
import { installQuietFocus } from "./lib/quietFocus";
import UserGate from "./app/UserGate";
import SignInGate from "./app/auth/SignInGate";
import DeletedAccountGate from "./app/auth/DeletedAccountGate";
// Code colors; before globals.css, which adjusts them.
import "highlight.js/styles/github-dark.min.css";
import "./app/globals.css";

// Silence one specific, benign three.js GLTFLoader warning. Our slimmed VRMs
// sparse-encode POSITION and drop the min/max accessor bounds (see the avatar
// optimization pipeline); three re-derives bounds from the buffer, so the
// warning is noise-only. Scoped to this exact message — every other warning
// (including any other GLTFLoader warning) passes through untouched.
{
  const origWarn = console.warn.bind(console);
  console.warn = (...args: unknown[]) => {
    if (typeof args[0] === "string" && args[0].includes("Missing min/max properties for accessor POSITION")) {
      return;
    }
    origWarn(...args);
  };
}

/**
 * Vite SPA entry point.
 *
 * Routing is React Router v8; the route config in routes.tsx is organized into
 * layout groups (dashboard vs fullscreen, nested sub-navs).
 *
 * NOTE: StrictMode is intentionally disabled — it double-mounts Canvas
 * components, causing WebGL context loss on the avatar page. Remove the
 * StrictMode wrapper once Three.js handles remount cleanly.
 */

// TASK-1184: `refetchOnWindowFocus: true` refetches on app:resync, never on a
// raw visibility change; the stream controller owns wake detection.
bindQueryFocusToResync(focusManager);

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 5 * 60_000,
      refetchOnWindowFocus: false,
      // Network return is an app:resync ("online"); opt in per query with
      // refetchOnWindowFocus, which now follows resync (TASK-1184).
      refetchOnReconnect: false,
      retry: 2,
    },
  },
});

/** Draws one Playground item for a bot; needs no user, so it stands outside the sign-in. */
const PlaygroundPicture = lazy(() => import("./app/(app)/(dashboard)/playground/PlaygroundPicture"));

function App() {
  // Auto-reload when a new build is deployed (installed-PWA stale-cache fix).
  useVersionGate();
  return useRoutes(routes);
}

window.__bawtStartup?.build(BUILD_ID);

// Record preload failures, but let them reach the nearest route boundary.
// Recovery is explicit so a stale chunk cannot silently discard a draft.
window.addEventListener("vite:preloadError", (event) => {
  window.__bawtStartup?.record(event.payload);
});

// TASK-3925: no focus ring on a button that was clicked, not tabbed to.
installQuietFocus(document);

// TASK-4540: every button looks pressed the moment it is touched.
installPressFeedback(document);

// TASK-2778: receives images from the OS share sheet; caches nothing else.
registerShareTargetWorker();

// Dev: a re-executed entry reloads once instead of mounting React twice.
if (claimEntryMount(window as unknown as Parameters<typeof claimEntryMount>[0], Boolean(import.meta.hot))) createRoot(document.getElementById("root")!).render(
  <RootErrorBoundary>
    <QueryClientProvider client={queryClient}>
      {/* No route (and so no data fetch) mounts until a user is known:
          signed in when sessions are on, then UserGate's identity. */}
      {window.location.pathname === "/playground-picture" ? <Suspense><PlaygroundPicture /></Suspense> : <DeletedAccountGate><SignInGate>
        <UserGate>
          <AppRouter>
            <NavigationGuards>
              <App />
            </NavigationGuards>
          </AppRouter>
        </UserGate>
      </SignInGate></DeletedAccountGate>}
      {/* Answers confirmAction() from every page, setup and sign-in included. */}
      <ConfirmHost />
    </QueryClientProvider>
  </RootErrorBoundary>,
);
