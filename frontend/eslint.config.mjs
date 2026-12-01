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

const eslintConfig = tseslint.config(
  {
    // Third-party / generated assets we don't own.
    ignores: [
      "public/**", // vendored opus-recorder workers + audio-output processor
      "dist/**", // vite build output (client + server)
      "node_modules/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  // NOTE: configs["recommended-latest"] (no .flat) is the LEGACY eslintrc
  // shape in v7 (plugins as a string array) and crashes flat-config ESLint;
  // the flat variants live under configs.flat.*.
  reactHooks.configs.flat["recommended-latest"],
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
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/lib/randomUuid.ts", "src/**/*.test.ts", "src/**/*.browser.tsx"],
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
  {
    // TODO(TASK-193): legacy pre-decomposition files. Shrink each below 500
    // effective lines, then DELETE its entry here. Do NOT add new files.
    files: [
      "src/app/chat/AgentActivityRow.tsx", // 1353
      "src/app/chat/ClaudeToolCallCard.tsx", // 854
      "src/app/chat/MessageList.tsx", // 679
      "src/app/chat/useChatStore.ts", // 588
      "src/app/chat/stream/ChatStreamContext.tsx", // 527
      "src/app/chat/activity/agentActivity.ts", // 516
    ],
    rules: {
      "max-lines": "off",
    },
  },
  domAssertConfig,
);

export default eslintConfig;
