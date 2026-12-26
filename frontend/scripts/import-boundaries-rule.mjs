// TASK-3984: which way imports may point. Works from paths alone (no file or
// type lookups), so ESLint's per-file cache stays valid.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import tseslint from "typescript-eslint";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

/**
 * Chat modules the rest of the app already imports. This list only shrinks:
 * import-boundaries-rule.test.mjs fails while it names one nobody uses.
 */
export const chatImportedOutside = JSON.parse(readFileSync(new URL("./chat-imported-outside.json", import.meta.url), "utf8"));

const zone = (file) => file.startsWith("src/lib/") ? "lib"
  : file.startsWith("src/app/chat/") ? "chat"
  : file.startsWith("src/") ? "app"
  : file.startsWith("server/lib/") ? "serverLib"
  : file.startsWith("server/") ? "server" : null;

/** The imported module as a path from frontend/, without its extension; null for a package. */
export function importedPath(from, specifier) {
  const target = specifier.startsWith("@/") ? `src/${specifier.slice(2)}`
    : /^\.{1,2}(\/|$)/.test(specifier) ? path.posix.join(path.posix.dirname(from), specifier) : null;
  return target?.replace(/[?#].*$/, "").replace(/\.(tsx?|mts|mjs|js)$/, "").replace(/\/(index)?$/, "") ?? null;
}

/** The boundary this import breaks, or null. */
export function brokenBoundary(from, target, allowedChat) {
  const source = zone(from);
  const dest = zone(`${target}/`);
  if (!source || !dest) return null;
  const toApp = dest === "app" || dest === "chat";
  const toServer = dest === "server" || dest === "serverLib";
  if (source === "lib" && toApp) return "libToApp";
  if (!source.startsWith("server") && toServer) return "clientToServer";
  if (source.startsWith("server") && toApp) return "serverToApp";
  if (source === "serverLib" && dest === "server") return "serverLibToRoute";
  if (source === "app" && dest === "chat" && !allowedChat.has(target)) return "intoChat";
  return null;
}

const rule = {
  meta: {
    type: "problem",
    schema: [{ type: "object", properties: { chatImportedOutside: { type: "array", items: { type: "string" } } }, additionalProperties: false }],
    messages: {
      libToApp: "src/lib is shared code and can't import src/app. Move the shared piece into src/lib, or this file next to the feature that uses it.",
      clientToServer: "Browser code can't import server/. Put what both need in src/lib.",
      serverToApp: "The server can't import src/app (the production image doesn't ship it). Put what both need in src/lib.",
      serverLibToRoute: "server/lib can't import from the routes that use it. Move the shared piece into server/lib.",
      intoChat: "This chat module is internal to chat. If it is really shared, move it to src/lib; don't add it to scripts/chat-imported-outside.json.",
    },
  },
  create(context) {
    const from = path.relative(ROOT, context.filename).split(path.sep).join("/");
    const allowedChat = new Set(context.options[0]?.chatImportedOutside ?? []);
    const check = (node) => {
      if (typeof node?.value !== "string") return;
      const target = importedPath(from, node.value);
      const messageId = target && brokenBoundary(from, target, allowedChat);
      if (messageId) context.report({ node, messageId });
    };
    return {
      ImportDeclaration: (node) => check(node.source),
      ExportNamedDeclaration: (node) => check(node.source),
      ExportAllDeclaration: (node) => check(node.source),
      ImportExpression: (node) => check(node.source),
      TSImportType: (node) => check(node.source ?? node.argument?.literal),
    };
  },
};

export const importBoundariesConfig = {
  name: "task-3984/import-boundaries",
  files: ["src/**/*.{ts,tsx,mts}", "server/**/*.{ts,tsx,mts}"],
  // Tests may set up a scene from anywhere.
  ignores: ["**/*.test.{ts,tsx,mts}", "**/*.browser.{ts,tsx}", "**/*.dom.ts"],
  languageOptions: { parser: tseslint.parser },
  plugins: { boundaries: { rules: { "import-direction": rule } } },
  rules: { "boundaries/import-direction": ["error", { chatImportedOutside }] },
};
