// Flat config, post-Vite (TASK-640). eslint-config-next was removed in the
// Next.js→Vite migration; this rebuilds the equivalent enforcement from its
// constituent pieces: @eslint/js recommended + typescript-eslint recommended
// + react-hooks recommended-latest (which carries the set-state-in-effect
// family). No Next.js plugin — there is no Next.js anymore.
import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import { domAssertConfig } from "./scripts/dom-assert-rule.mjs";
import { importBoundariesConfig } from "./scripts/import-boundaries-rule.mjs";

const eslintConfig = tseslint.config(
  {
    // Third-party / generated assets we don't own.
    ignores: [
      "public/**", // vendored opus-recorder workers + audio-output processor
      "dist/**", // vite build output (client + server)
      "node_modules/**",
    ],
  },
  {
    // The server is linted for import boundaries only (TASK-3984).
    ignores: ["server/**"],
    extends: [
      js.configs.recommended,
      ...tseslint.configs.recommended,
      // NOTE: configs["recommended-latest"] (no .flat) is the LEGACY eslintrc
      // shape in v7 (plugins as a string array) and crashes flat-config ESLint;
      // the flat variants live under configs.flat.*.
      reactHooks.configs.flat["recommended-latest"],
    ],
  },
  {
    files: ["server/**"],
    plugins: { "@typescript-eslint": tseslint.plugin },
    linterOptions: { reportUnusedDisableDirectives: "off" },
  },
  {
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.node,
      },
    },
  },
  {
    // TASK-696: Markdown parsing is centralized behind exactly two public
    // variants in lib/MarkdownRenderer. Consumers choose RichMarkdown or
    // CoreMarkdown; they do not assemble a third rendering pipeline.
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/lib/MarkdownRenderer.tsx"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "react-markdown",
              message: "Use RichMarkdown or CoreMarkdown from @/lib/MarkdownRenderer.",
            },
          ],
          patterns: [
            {
              group: ["remark-*", "rehype-*"],
              message: "Remark/rehype configuration belongs to the shared Markdown renderer.",
            },
          ],
        },
      ],
    },
  },
  {
    // TASK-1287: crypto.randomUUID only exists in secure contexts (HTTPS or
    // localhost). Self-hosted tenants serve plain HTTP on a LAN IP, where it
    // is undefined and crashed the app shell. Browser code goes through the
    // getRandomValues-backed helper. Browser tests run on localhost (secure).
    // TASK-3981: navigator.clipboard is missing there for the same reason, so
    // copy buttons go through the helper that has a plain-HTTP path.
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/lib/randomUuid.ts", "src/lib/clipboard.ts", "src/**/*.test.ts", "src/**/*.browser.tsx"],
    rules: {
      // Any `<x>.randomUUID` (crypto, window.crypto, globalThis.crypto, aliases),
      // its computed forms `<x>["randomUUID"]` / `<x>[`randomUUID`]`, and
      // destructuring `const { randomUUID } = crypto` (TASK-1288). Guarded by
      // scripts/randomuuid-rule.test.mjs.
      "no-restricted-syntax": [
        "error",
        ...[
          "MemberExpression[property.name='randomUUID']",
          "MemberExpression[computed=true][property.value='randomUUID']",
          "MemberExpression[computed=true][property.type='TemplateLiteral'][property.quasis.length=1][property.quasis.0.value.cooked='randomUUID']",
          "ObjectPattern > Property[key.name='randomUUID']",
          "ObjectPattern > Property[key.value='randomUUID']",
        ].map((selector) => ({
          selector,
          message: "Use randomUuid() from @/lib/randomUuid; crypto.randomUUID is undefined over plain HTTP.",
        })),
        ...[
          "MemberExpression[object.name='navigator'][property.name='clipboard']",
          "MemberExpression[object.property.name='navigator'][property.name='clipboard']",
          "VariableDeclarator[init.name='navigator'] > ObjectPattern > Property[key.name='clipboard']",
          "CallExpression[callee.property.name='execCommand']",
        ].map((selector) => ({
          selector,
          message: "Use copyToClipboard() from @/lib/clipboard; navigator.clipboard is undefined over plain HTTP.",
        })),
        // TASK-3984: in-app events go through one typed map.
        ...[
          "CallExpression[callee.object.name='window'][callee.property.name=/^(add|remove)EventListener$/][arguments.0.value=/^(?!vite:)[a-z-]+:/]",
          "CallExpression[callee.object.name='window'][callee.property.name='dispatchEvent'] > NewExpression[arguments.0.value=/^[a-z-]+:/]",
        ].map((selector) => ({
          selector,
          message: "Use emitAppEvent/onAppEvent from @/lib/appEvents and declare the event in AppEvents.",
        })),
      ],
    },
  },
  {
    // Anti-monolith budget for the chat module (TASK-193).
    // See src/app/chat/ARCHITECTURE.md for where new code goes.
    files: ["src/app/chat/**/*.ts", "src/app/chat/**/*.tsx"],
    rules: {
      "max-lines": [
        "error",
        { max: 500, skipBlankLines: true, skipComments: true },
      ],
    },
  },
  // Over the limit when it was set. Each is held at its present size, so it can
  // only shrink: lower its number as it does, and delete the entry below 500.
  // Do NOT add files or raise a number.
  ...Object.entries({
    "src/app/chat/MessageList.tsx": 796,
    "src/app/chat/useChatStore.ts": 1026,
    "src/app/chat/activity/agentActivity.ts": 578,
  }).map(([file, max]) => ({
    files: [file],
    rules: { "max-lines": ["error", { max, skipBlankLines: true, skipComments: true }] },
  })),
  {
    // The server strips control characters on purpose, and its tests stand in
    // for whole libraries, where `any` costs less than a full fake type.
    files: ["server/**/*.ts"],
    rules: {
      "no-control-regex": "off",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", ignoreRestSiblings: true },
      ],
    },
  },
  {
    files: ["server/**/*.test.ts"],
    rules: { "@typescript-eslint/no-explicit-any": "off" },
  },
  domAssertConfig,
  importBoundariesConfig,
);

export default eslintConfig;
