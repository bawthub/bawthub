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
