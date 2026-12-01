## UI & State Architecture Overview

### Framework & Tooling
- **Next.js 16.1.6** with App Router (React 19.2)
- **TypeScript 5** for type safety
- **Tailwind CSS 4.2** with CSS variables for theming
- **Prisma 7** with PostgreSQL (for persistent data)
- **TanStack React Query 5** for server state management
- **pnpm** as package manager

### Directory Structure
Components, hooks, and utilities live directly in `src/app/` organized by feature, with shared code in `src/lib/`. The `(app)/` route group contains the main UI sections:

| Directory | Purpose |
|-----------|---------|
| `(app)/chat/` | Text chat UI with streaming responses |
| `(app)/voice/` | Voice call interface with animated orb |
| `(app)/tools/` | Tools dashboard (bots, memory, turn logs, TTS admin, ops, system, raw API) |
| `(app)/unraid/` | Unraid container management dashboard |
| `(app)/avatar/` | 3D avatar system with VRM models |
| `(app)/agents/` | Agent task system for AI-driven workflows |
| `(app)/docker/` | Docker container monitoring |
| `api/` | Next.js API routes (llm-bawt proxy, Unraid, agents, etc.) |
| `lib/` | Shared utilities, Prisma client, reusable UI components |

### State Management
Hybrid approach using multiple patterns:

| Pattern | Usage |
|---------|-------|
| `zustand` | Global client state (notification center, nav favorites) |
| `TanStack Query` | Server state caching and synchronization |
| `useState` | Local component state for connection, config, errors |
| `useRef` | Mutable refs for audio nodes, timers, media streams |
| `useCallback`/`useMemo` | Memoization for callbacks and derived state |
| `useEffect` | Side effects for WebSocket and audio processing |

### Key State in BawtHub.tsx (main orchestrator)
- `shouldConnect` — WebSocket connection toggle
- `rawChatHistory` — Real-time transcription array
- `bawthubConfig` — Voice selection, instructions, settings
- `healthStatus` / `errors` — Backend health and error tracking

### Custom Hooks

| Hook | Responsibility |
|------|----------------|
| `useAudioSystem` | Web Audio API, Opus encoder/decoder |
| `useMicrophonePermission` | Microphone access handling |
| `useWebSocketUrl` | Backend URL resolution |
| `useLocalStorageState` | Generic localStorage persistence |
| `useWakeLock` | Prevents screen sleep during calls |
| `useBots` | Bot list fetching from llm-bawt |

### Communication Patterns

**WebSocket (real-time audio)** via `react-use-websocket`:
- Incoming: `response.audio.delta`, `conversation.item.input_audio_transcription.delta`, `response.text.delta`
- Outgoing: `input_audio_buffer.append`, `session.update`

**REST API (backend — voice pipeline)**:
- `GET /v1/health` — System health (TTS, STT, LLM status)
- `GET /v1/tts/voices` — Available TTS voices (`/v1/voices` is a deprecated Moshi alias for old Home Assistant integrations)
- `GET/PUT/PATCH /v1/tts/admin/config` — TTS administration. GET returns the config and `updated_at` revision; legacy PUT retains full Py/catalog replacement semantics. PATCH requires `expected_updated_at` and only the edited section's changed fields (e.g. `{ "expected_updated_at": "…", "playback": { "chat_output_gain": 3 } }`). Omitted fields remain unchanged; nullable fields accept explicit null; supplied catalog arrays replace that collection. Stale revisions return 409 without writing. No-op saves preserve the revision/files, and non-Py edits do not rewrite `tts.toml`. `/tools/tts` has independent Py/Azure/Grok/Playback/Catalog save controls; concurrent local drafts survive saves/refresh, and conflicts require explicit review. Restart uses saved settings only and never saves drafts.
- `POST /v1/tts/preview` — Voice preview audio
- `GET /v1/tts/admin/capabilities` — Restart capability. `restart_configured` is true when the backend has a readable llm-bawt service token (`BAWTHUB_SERVICE_TOKEN_FILE`/`BAWTHUB_SERVICE_TOKEN`).
- `POST /v1/tts/admin/restart` — TTS container restart. The backend has no Docker access (TASK-1171): it asks llm-bawt's `POST /v1/media/local-video/handoff/tts-restart`, which takes the GPU handoff fence and runs the `bawthub.restart-tts` ops job, then polls until llm-bawt releases the fence and TTS passes two health checks. Terminal statuses: `completed`, `failed`, `timeout` (released but never healthy) and `uncertain` (the fence was still held at the deadline; never retried automatically).

**REST API (frontend proxy → llm-bawt)**:
- `POST /api/chat` → `/v1/chat/completions` — Streaming chat
- `GET /api/chat/bots` → `/v1/bots` — Bot list
- `GET /api/chat/models` → `/v1/models` — Model list
- `GET /api/chat/history` → `/v1/history/*` — Message history
- `*/api/chat/memory/*` → `/v1/memory/*` — Memory operations
- `GET /api/chat/tool-calls` → `/v1/tool-calls` — Tool execution logs
- `GET /api/chat/turn-logs` → `/v1/turn-logs` — Turn/conversation logs
- `*/api/chat/proxy/[...path]` → `/v1/*` — Catch-all proxy

### Audio Pipeline
```
Microphone → MediaStream → OpusRecorder → Base64 → WebSocket
                                                       ↓
AudioContext ← AudioWorklet ← Opus Decoder ← Base64 ← WebSocket
```

### Main Components

| Component | Responsibility |
|-----------|----------------|
| `BawtHub` | Main orchestrator — WebSocket, audio, chat state |
| `AnimatedOrb` | Audio-reactive canvas visualization |
| `FloatingTranscript` | Real-time transcription display |
| `VoiceSelector` | AI voice dropdown |
| `MemoryPanel` | Conversation history sidebar |
| `ChatUI` | Full text chat interface with streaming |
| `AppMainNav` | Main navigation with favorites and sub-navigation |
| `ServiceDashboard` | First-party ops-observed service cards and catalog action links |
| `AvatarControlPanel` | 3D avatar configuration and preview |

### Styling
- Tailwind CSS 4.2 with custom CSS variables
- Dark glass morphism theme with blue/cyan accents (`.glass-panel`)
- Custom animations (slide-up, fade-in, glow-pulse, shimmer)
- System UI font stack; no bundled web font

### Database (Prisma)
PostgreSQL via Prisma 7 stores persistent UI data:
- `UnraidContainer` / `UnraidContainerGroup` — Unraid dashboard state
- `UserPreference` — User settings (key-value)
- `BotColorMapping` — Bot color overrides
- `AvatarSettings` / `AvatarSettingsPreset` — 3D avatar configuration
- `BoneMapping` — Skeleton mapping for animation retargeting
- `BotReplyNotification` — Notification center
- `AgentProject` / `AgentTask` / `AgentStep` — Agent task tracking
- `Upload` — File upload metadata
- `AgentActivity` — Activity audit log