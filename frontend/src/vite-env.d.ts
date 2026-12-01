/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** llm-bawt backend URL (replaces NEXT_PUBLIC_BACKEND_URL) */
  readonly VITE_BACKEND_URL: string;
  /** Whether running inside Docker */
  readonly VITE_IN_DOCKER: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

/** Deploy id baked in at build time (Vite `define`). "dev" for local/HMR. */
declare const __BUILD_ID__: string;
