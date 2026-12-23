// Preloaded into the agents' Playwright MCP server (docker-compose.agent-tools.yml):
// forwards 127.0.0.1:UI_FORWARD_PORT inside its container to the frontend, so
// http://localhost:<port> is the BawtHub UI there too (TASK-3813).
const net = require("node:net");

const port = Number(process.env.UI_FORWARD_PORT);
// The dev frontend overlay serves the UI from Vite instead of the image's port.
const hostPort = process.env.UI_FORWARD_DEV ? 5173 : 3000;
const flag = process.argv.indexOf("--port");

// NODE_OPTIONS also reaches short-lived node processes such as the
// healthcheck; only the server itself, started with --port, forwards.
if (flag > 0 && port === Number(process.argv[flag + 1])) {
  // The browser server's own port: two listeners would fight over it.
  console.error(`ui forward on ${port}: off, the browser tools use this port`);
} else if (port > 0 && flag > 0) {
  net
    .createServer((client) => {
      const upstream = net.connect(hostPort, "frontend");
      client.on("error", () => upstream.destroy());
      upstream.on("error", () => client.destroy());
      client.on("close", () => upstream.destroy());
      upstream.on("close", () => client.destroy());
      client.pipe(upstream).pipe(client);
    })
    // Never take the browser down over this: log it and carry on without.
    .on("error", (error) => console.error(`ui forward on ${port}: ${error.message}`))
    .listen(port, "127.0.0.1")
    .unref();
}
