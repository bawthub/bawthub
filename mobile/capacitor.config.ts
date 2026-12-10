import type { CapacitorConfig } from "@capacitor/cli";

// The shell loads the install's live web app, so web releases never need an
// app rebuild. The server address is chosen at build time.
const serverUrl = process.env.BAWTHUB_SERVER_URL?.trim();
if (!serverUrl) {
  throw new Error("Set BAWTHUB_SERVER_URL to the BawtHub web address this app should open.");
}
const serverHost = new URL(serverUrl).hostname;

// Other installs the app can switch to (Settings › Phone app), as
// "Name=https://host,Name=https://host" (e.g. a dev install). Optional.
const extraServers = (process.env.BAWTHUB_EXTRA_SERVERS ?? "")
  .split(",")
  .map((entry) => entry.trim())
  .filter(Boolean)
  .map((entry) => {
    const at = entry.indexOf("=");
    const name = at > 0 ? entry.slice(0, at).trim() : entry;
    const url = new URL(at > 0 ? entry.slice(at + 1).trim() : entry);
    if (url.protocol !== "https:") throw new Error(`BAWTHUB_EXTRA_SERVERS needs https addresses: ${entry}`);
    return { name, url: url.origin };
  });

const config: CapacitorConfig = {
  appId: "com.bawthub.app",
  appName: "BawtHub",
  webDir: "www",
  server: {
    url: serverUrl,
    // Only the install's own origin gets the native bridge; everything else
    // (sign-in providers, external links) opens in the browser.
    allowNavigation: [serverHost],
    errorPath: "index.html",
  },
  plugins: {
    // MainActivity pads the window for the system bars itself (black bars);
    // the web app doesn't pad for them. DARK = light icons on the navy bars.
    SystemBars: { insetsHandling: "disable", style: "DARK" },
    // Read by the app's Servers.kt; the built-in server is always first.
    BawtHubShell: { servers: extraServers },
  },
  android: {
    // The web app registers a service worker; without this, pages it serves
    // never get the native bridge (capacitor#5278).
    resolveServiceWorkerRequests: true,
    allowMixedContent: false,
    // No captureInput: it hands the keyboard a TYPE_NULL field, which turns
    // off suggestions, autocorrect and composing in every text box.
    webContentsDebuggingEnabled: process.env.BAWTHUB_WEBVIEW_DEBUG === "1",
  },
};

export default config;
