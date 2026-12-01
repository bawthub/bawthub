// Every server fetch to llm-bawt carries this caller's API key (llm-bawt TASK-2380).
// Imported first by index.ts: imports evaluate before index.ts's own body, and
// some modules capture `fetch` at load time (default dependency objects), so the
// wrapper must be installed before any of them is evaluated.
import { installLlmApiKeyFetch } from "./lib/auth/llmApiKey";

installLlmApiKeyFetch();
