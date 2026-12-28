/*
 * BawtHub share target (TASK-2778).
 *
 * The installed app appears in Android's share sheet (manifest share_target).
 * A share POSTs the images to /share-target; this worker keeps them in Cache
 * Storage and sends the app to /chat?shared=<id>, where the chat composer
 * picks them up as attachments (src/app/chat/sharedImages.ts).
 *
 * Every other request passes straight through: the worker caches nothing else.
 *
 * Web push (TASK-2812): this is also the app's one service worker for push.
 * A push carries {title, body, url, tag, image?, icon?}; tapping the notification
 * focuses an open BawtHub window and sends it to `url` (an app path), or opens
 * one. `image` and `icon` are app paths the browser loads with the user's
 * sign-in; one it can't load is left out and the text still shows.
 */

const SHARE_CACHE = "bawthub-share-target";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "POST") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname !== "/share-target") return;
  event.respondWith(receiveShare(request));
});

async function receiveShare(request) {
  try {
    const form = await request.formData();
    const files = form
      .getAll("images")
      .filter((value) => typeof value !== "string" && value.size > 0);
    if (files.length === 0) return Response.redirect("/chat", 303);

    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    // Shares accumulate: each one reloads the app, so earlier shares stay here
    // until the composer sends or removes them (TASK-2923).
    const cache = await caches.open(SHARE_CACHE);
    await Promise.all(
      files.map((file, index) =>
        cache.put(
          `/__share/${id}/${index}`,
          new Response(file, {
            headers: {
              "Content-Type": file.type || "application/octet-stream",
              "X-Share-Name": encodeURIComponent(file.name || `shared-${index + 1}`),
            },
          }),
        ),
      ),
    );
    return Response.redirect(`/chat?shared=${id}`, 303);
  } catch (error) {
    console.error("[share-target] could not store shared images", error);
    return Response.redirect("/chat", 303);
  }
}

/** An app path only; anything else opens the app root. */
function appPath(value) {
  return typeof value === "string" && value.startsWith("/") && !value.startsWith("//") ? value : "/";
}

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : "" };
  }
  const options = {
    body: data.body || "",
    icon: data.icon ? appPath(data.icon) : "/icon-192.png",
    badge: "/notification-badge.png",
    data: { url: appPath(data.url) },
  };
  if (data.image) options.image = appPath(data.image);
  // Same tag replaces that bot's previous notification; renotify still buzzes.
  if (data.tag) {
    options.tag = data.tag;
    options.renotify = true;
  }
  event.waitUntil(self.registration.showNotification(data.title || "BawtHub", options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(appPath(event.notification.data && event.notification.data.url), self.location.origin);
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const open = windows.find((client) => new URL(client.url).origin === self.location.origin);
    if (open) {
      await open.focus();
      if ("navigate" in open) {
        try {
          await open.navigate(target.href);
          return;
        } catch {
          // An uncontrolled window can't be navigated; fall through to a new one.
        }
      } else {
        return;
      }
    }
    await self.clients.openWindow(target.href);
  })());
});
