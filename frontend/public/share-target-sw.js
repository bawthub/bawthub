/*
 * BawtHub share target (TASK-2778).
 *
 * The installed app appears in Android's share sheet (manifest share_target).
 * A share POSTs the images to /share-target; this worker keeps them in Cache
 * Storage and sends the app to /chat?shared=<id>, where the chat composer
 * picks them up as attachments (src/app/chat/sharedImages.ts).
 *
 * Every other request passes straight through: the worker caches nothing else.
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
    // One pending share at a time: drop anything an earlier share left behind.
    await caches.delete(SHARE_CACHE);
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
