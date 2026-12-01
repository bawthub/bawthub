# User Guide

Detailed walkthrough of bawthub features and how to use them. For installation, see the [README](../README.md).

## Navigation

The app has a persistent top navigation bar with these sections:

| Section | Path | Purpose |
|---------|------|---------|
| **Home** | `/` | Dashboard with nav tiles, clock, weather |
| **Voice** | `/voice` | Real-time voice conversations |
| **Chat** | `/chat` | Text-based chat with streaming responses |
| **Tools** | `/tools/*` | Administration and monitoring (10+ sub-pages) |
| **Agents** | `/agents` | Agent task orchestration and project management |
| **Docker** | `/docker` | Docker container monitoring |
| **Avatar** | `/avatar` | 3D avatar viewer and configuration |

The nav bar includes a **bot selector** (switch active bot), **voice selector** (change TTS voice), and **user selector** (switch user context). These persist across page navigation.

**Favorites** — pin up to 6 frequently used pages as quick-access shortcuts in the nav bar. Manage favorites from the Settings page.

---

## Voice Conversations

**Path:** `/voice`

### Starting a Voice Call
1. Select a bot from the nav bar dropdown
2. Select a voice from the voice selector
3. Click the **Connect** button — the animated orb activates
4. Grant microphone access when prompted
5. Start speaking — the floating transcript shows your words in real time

### During a Call
- **Speak naturally** — the system detects when you stop talking and generates a response
- **Interrupt** — start talking while the bot is speaking and it stops immediately
- **Floating transcript** shows both your speech (STT) and the bot's response (LLM text)
- **Tool activity** appears inline when the LLM executes tools during voice calls
- The **animated orb** pulses with audio levels from both microphone input and TTS output

### Voice Configuration
- **Voice** — choose from ~18 available voices (VCTK and Expresso datasets)
- **Bot** — different bots have different personalities, models, and tool access
- **TTS Mode** — some bots optimize output for spoken delivery (shorter, more conversational)

### Health Status
The voice page shows connection status for all three backend services:
- **STT** (speech-to-text) — microphone transcription
- **TTS** (text-to-speech) — voice synthesis
- **LLM** (language model) — response generation

If any service is down, the UI shows which one and the voice call won't start.

---

## Text Chat

**Path:** `/chat`

### Sending Messages
1. Select a bot from the nav bar
2. Type your message in the input field
3. Press **Enter** or click Send
4. The response streams in real-time with markdown rendering

### Features
- **Image attachments** — click the image icon to upload images with your message
- **Markdown rendering** — responses render with headings, lists, code blocks, tables, links
- **Code highlighting** — fenced code blocks have syntax highlighting
- **Tool call visibility** — when the LLM uses tools, you see the tool name, arguments, and result inline in the message
- **Streaming** — responses appear word-by-word as they generate; click the stop button to abort
- **Message history** — scroll up to load older messages (paginated, 10 at a time)
- **Per-bot history** — each bot maintains separate conversation history
- **Copy** — click to copy any message content
- **Delete** — remove individual messages from history
- **Summary toggle** — include/exclude memory summaries in bot context

### Multi-User
Switch the user selector in the nav to chat as different users. Each user has their own conversation history with each bot.

---

## Agent Task System

**Path:** `/agents`

The agent system enables structured delegation of work to AI bots. It provides project scoping, task lifecycle management, and automated planning/dispatch.

### Concepts

- **Project** — a container for related tasks with a context prompt (markdown) that gives bots background information about the scope, goals, and guidelines. Each project can have an assigned **project manager bot**.
- **Task** — a unit of work with a title, description, priority, status, and execution steps. Tasks belong to a project and can be assigned to an **agent bot** for execution.
- **Step** — an individual action within a task (e.g., read file, edit file, run command, search). Steps have their own status tracking.
- **Activity** — an audit log entry recording who did what and when (user, bot, cron, or system).

### Task Lifecycle

```
QUEUED → PLANNING → REFINED → IN_PROGRESS → REVIEW → COMPLETED
                                                   ↘ FAILED
                                                   ↘ CANCELLED
```

| Status | Meaning |
|--------|---------|
| `QUEUED` | Task created, waiting for planning or execution |
| `PLANNING` | A bot is writing specs and creating execution steps |
| `REFINED` | Plan is complete (`planned=true`), ready for dispatch |
| `IN_PROGRESS` | An agent bot is actively executing the task |
| `REVIEW` | Agent finished work, waiting for human review |
| `COMPLETED` | Human approved the result |
| `FAILED` | Agent couldn't complete the task |
| `CANCELLED` | Task was cancelled by user |

### Creating a Task

1. Navigate to `/agents` → click **Projects** tab
2. Select a project (or create one first)
3. Click **New Task**
4. Enter a title and optional description
5. Click **Generate Plan** — the LLM suggests execution steps
6. Review/edit the steps, then click **Create Task**

The task is created with `status=QUEUED` and can be dispatched manually or picked up by the automated cron.

### Planning

There are two planning paths:

**Manual planning:**
- Edit the task description and steps yourself
- Mark the task as `planned=true` via the UI

**Automated planning (project manager bot):**
- Assign a project manager bot to the project
- The cron endpoint (`POST /api/agents/cron/project-manager`) finds unplanned tasks
- The PM bot receives the task context and writes detailed specs + execution steps
- Bot sets `planned=true` when done

### Dispatching a Task

**Manual dispatch:**
1. Open a task in the UI
2. Click the **Dispatch** dropdown and select an agent bot
3. Click **Dispatch Now**
4. The task status changes to `IN_PROGRESS`
5. The agent bot receives the task context and begins execution

**Automated dispatch:**
- The cron endpoint finds planned tasks and idle agent bots
- Matches tasks to bots (preferring bots in the same project)
- Auto-dispatches with priority ordering (URGENT first, then by age)

### What Happens During Execution

When a task is dispatched:
1. The system builds an execution prompt with the task description, steps, and project context
2. The prompt is sent to llm-bawt as a chat completion request for the selected bot
3. The agent bot works through the steps, updating status via REST API callbacks
4. Step outputs are recorded (file contents, command results, etc.)
5. When finished, the bot sets `status=REVIEW` with a summary response

### Reviewing Results

1. Navigate to the task — the **Review Panel** shows the bot's response
2. Read the summary and check step outputs
3. **Approve** → set status to `COMPLETED`
4. **Revise** → edit the task description/steps and dispatch again
5. **Cancel** → set status to `CANCELLED`

### Promoting Tasks to Projects

A task that grows in scope can be **promoted** to a full project:
1. Open the task → click **Promote to Project**
2. A new project is created from the task's title and description
3. The task moves into the new project
4. You can now add more tasks, assign a PM bot, and set project context

### Project Chat

Projects with an assigned bot support direct conversation:
- Open the project → use the chat panel
- Discuss project direction, ask questions, or request task adjustments
- The bot receives the full project context and task list in its system prompt

### Dashboard View

The main Agents page (`/agents`) shows a bot-centric overview:
- Each bot has a card showing active tasks (in-progress, planning), queued tasks, and recent completions
- Streaming indicators show when bots are actively generating
- Activity feed timeline shows all events across all bots

---

## Tools Dashboard

**Path:** `/tools/*`

### Turn Logs (`/tools/turn-logs`)
Per-turn conversation analytics. Each LLM "turn" (user message → bot response) is logged with:
- Full request payload (messages, model, parameters)
- Tool calls executed (name, arguments, result)
- Response text and metadata
- Error details if the turn failed

**Actions:** Filter by "has tools" or "errors only", full-text search, sort by date, click a turn to inspect the full JSON payload with collapsible tree view.

### Bots (`/tools/bots`)
Create and edit bot configurations:
- **System prompt** — the core instructions that define the bot's personality and behavior
- **Model** — select the LLM model (grouped by provider: OpenAI, Anthropic, Google, xAI, local)
- **Voice** — default TTS voice for voice conversations
- **Capabilities** — toggle tools, search, memory, Home Assistant access
- **Flags** — voice-optimized output, include summaries, TTS mode
- **Color** — hex color for visual identity across the UI

Each bot can also have per-bot prompt snippets for persona, response style, tools policy, and memory policy.

### Memory (`/tools/memory`)
Manage conversation memory:
- **Rebuild summaries** — select sessions by date range, choose rebuild mode (heuristic vs exact), optionally purge old summaries
- **View summaries** — browse, edit, or delete existing memory summaries
- **Stats** — total memory count, embedding count, last updated
- **Search** — filter by bot or user context

### TTS Admin (`/tools/tts`)
Text-to-speech management:
- **Voice browser** — filterable list of all available voices with enabled/disabled toggles
- **Preview** — type custom text and hear any voice speak it
- **Settings** — adjust TTS parameters (temperature, CFG coefficient, padding, batch size, quantization)
- **Container restart** — trigger a restart of the TTS Docker container with status polling

### Profile (`/tools/profile`)
User and bot attribute management:
- Select any user or bot entity
- View/edit profile metadata (name, description, email)
- Browse attributes with category, key, value, confidence score, and data source
- Add new attributes or delete existing ones
- Force a profile regeneration

### Models (`/tools/models`)
LLM model registry:
- View all registered models with type badges (OpenAI, Grok, GGUF, etc.)
- Add new models with type, ID, repo, and description
- Edit or delete existing models

### Prompts (`/tools/prompts`)
System prompt library with version control:
- Browse prompts by key, title, category, or source
- Edit prompt body with template variable support
- View version history with diff viewer (old vs new)
- Revert to any previous revision
- Validate template variable substitution

### Settings (`/tools/settings`)
UI preferences:
- Manage navigation favorites (add/remove/reorder)
- Configure bot color schemes with live preview (swatch, avatar, chat bubble, accent text)
- Sync colors from bot profiles

### Raw API (`/tools/raw`)
Interactive OpenAPI/Swagger explorer for the llm-bawt backend. Try out any endpoint directly from the browser with form-based inputs and response previews. All calls are proxied through the Next.js `/api/chat/proxy/*` routes.

### System (`/tools/system`)
System-level monitoring and diagnostics dashboard with health checks and operational metrics.

### Chat History (`/tools/chat`)
Browse conversation history and memory summaries:
- View messages by timestamp, role, and content
- Switch between raw history and summarized views
- Edit or delete individual entries

---

## Unraid Dashboard

**Path:** `/unraid`

Docker container management for Unraid servers.

### Container Cards
Each container shows:
- Status dot (green = running, amber = paused, red = exited)
- Container name, image, status text
- Web UI link (clickable to open the container's web interface)

### Actions
- **Start / Stop / Restart** — control container state with status polling
- **Logs** — view container logs in a scrollable panel
- **Edit** — open the container in the Unraid management UI
- **Hide** — remove from the dashboard view (reversible)

### Organization
- **Groups** — drag-and-drop containers into named groups
- **Reorder** — sort groups and containers within groups
- **Filters** — show only running containers, containers with URLs, or grouped containers
- **Search** — filter by container name

Container state refreshes automatically every 30 seconds.

---

## 3D Avatar

**Path:** `/avatar`

### Viewer
- Load VRM or GLB/GLTF 3D models
- Lip-sync animation during TTS playback (amplitude-driven)
- Multiple camera presets with smooth transitions

### Configuration
- Material overrides (colors, opacity)
- Mesh visibility toggles
- Scene lighting adjustments
- Bone mapping editor for animation retargeting (Mixamo compatibility)
- Preset system for saving and switching configurations

---

## Docker

**Path:** `/docker`

Docker container monitoring for the local Docker daemon. Shows running containers with status, ports, and basic metadata.

---

## Home Page

**Path:** `/`

Dashboard with:
- **Navigation tiles** — large cards linking to Voice, Chat, Avatar, Tools, Docker, Agents
- **Flip clock** — animated time display
- **Weather widget** — current conditions from Home Assistant (temperature, description, animated icon)
- **Favorites** — customizable quick-access shortcuts to any page

---

## Keyboard Shortcuts

| Shortcut | Action |
|----------|--------|
| `Enter` | Send message (chat) |
| `Ctrl/Cmd + Enter` | Send message (alternative) |
| `Escape` | Close modals, dismiss menus |

---

## Real-Time Events

The app maintains a Server-Sent Events (SSE) connection for real-time updates:
- Turn completion notifications
- Tool activity changes
- Agent task status updates
- Animation trigger events

These events update the UI without polling, so the chat and agent pages reflect changes immediately.
