// Helpers for setup.ps1 (Windows CI only).
//   node server.mjs serve <dir>  serves <dir> (update manifest, setup file) on
//                                http://localhost:8377, and a stand-in BawtHub
//                                on https://localhost:8443 (cert.pem, key.pem)
//   node server.mjs eval <js>    runs <js> in the app's window over its
//                                debugging port and prints the result as JSON
import { readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { join } from "node:path";

const [mode, arg] = process.argv.slice(2);

if (mode === "serve") {
  http.createServer((req, res) => {
    try {
      res.end(readFileSync(join(arg, new URL(req.url, "http://localhost").pathname.replaceAll("..", ""))));
    } catch {
      res.writeHead(404).end();
    }
  }).listen(8377);
  const tls = { cert: readFileSync(join(arg, "cert.pem")), key: readFileSync(join(arg, "key.pem")) };
  https.createServer(tls, (_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<!doctype html><title>avatar</title><body style='background:#101430;color:#fff'>stand-in avatar page");
  }).listen(8443);
} else {
  const pages = await (await fetch("http://127.0.0.1:9222/json")).json();
  const ws = new WebSocket(pages.find((p) => p.type === "page").webSocketDebuggerUrl);
  const timer = setTimeout(() => { console.error("no answer"); process.exit(1); }, 40_000);
  ws.onopen = () => ws.send(JSON.stringify({
    id: 1, method: "Runtime.evaluate",
    params: { expression: `(async () => { const invoke = window.__TAURI__.core.invoke; ${arg} })()`, awaitPromise: true, returnByValue: true, userGesture: true },
  }));
  ws.onmessage = (m) => {
    const { result } = JSON.parse(m.data);
    clearTimeout(timer);
    if (result?.exceptionDetails) {
      console.error(result.exceptionDetails.exception?.description ?? JSON.stringify(result.exceptionDetails.exception?.value));
      process.exit(1);
    }
    console.log(JSON.stringify(result?.result?.value ?? null));
    process.exit(0);
  };
}
