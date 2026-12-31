// Generated from frontend/src/app/chat/status/terminalTurnStatus.ts. Don't edit: run node scripts/build-bh-turn-status.mjs in frontend.
Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
// src/lib/format.ts
/** A running clock: "0:47", "60:05"; with `hours`, "1:00:05". */
function formatClock(seconds, { hours = false } = {}) {
	const total = Math.max(0, Math.floor(seconds));
	const pad = (value) => String(value).padStart(2, "0");
	if (hours && total >= 3600) return `${Math.floor(total / 3600)}:${pad(Math.floor(total % 3600 / 60))}:${pad(total % 60)}`;
	return `${Math.floor(total / 60)}:${pad(total % 60)}`;
}
// src/app/chat/composerStatusFormat.ts
function formatTurnElapsed(elapsedMs, compact = false) {
	const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1e3));
	const hours = Math.floor(totalSeconds / 3600);
	if (compact && hours > 0) return hours >= 100 ? `${hours}h` : `${hours}h${String(Math.floor(totalSeconds % 3600 / 60)).padStart(2, "0")}m`;
	return formatClock(totalSeconds, { hours: true });
}
// src/app/chat/toolIdentity.ts
/**
* True for the AskUserQuestion tool, including MCP-namespaced variants
* (`mcp__<server>__AskUserQuestion`). The single definition of "this call is a
* question" — asks render as question records, never as generic tool cards.
*/
function isAskUserQuestionCall(call) {
	return call.name?.split("__").pop() === "AskUserQuestion";
}
// src/app/chat/activity/toolTiming.ts
/** When the tool began running: execution start if reported, else emit time. */
function toolRunStartIso(call) {
	return call.executingAt || call.createdAt;
}
/**
* Still waiting to run. Only backends that report execution start mark their
* calls `execTracked`; every other call is treated as running from emit time,
* so a backend without the signal can never strand a card in "queued".
*/
function isToolQueued(call) {
	return call.status === "pending" && !!call.execTracked && !call.executingAt;
}
/**
* The one call a turn's status names (TASK-3961): the newest top-level call
* that is really running, so calls queued behind it never take its place. Only
* when nothing is known to be running is it the newest call still waiting.
*/
function currentToolCall(calls) {
	const pending = calls.filter((call) => !call.parentToolUseId && call.status === "pending").reverse();
	return pending.find((call) => !isToolQueued(call)) ?? pending[0];
}
// src/app/chat/toolPresentation.ts
function parseNamespacedToolName(name) {
	const match = /^([a-z0-9]+)__([^_][\w-]*)__([\s\S]+)$/i.exec(name.trim());
	if (!match) return null;
	return {
		prefix: match[1],
		namespace: match[2],
		tool: match[3]
	};
}
function isMcpToolName(name) {
	return parseNamespacedToolName(name)?.prefix === "mcp";
}
/** Codex native tool names that are the same tool as a Claude built-in. */
var TOOL_NAME_ALIASES = {
	shell: "Bash",
	exec_command: "Bash",
	web_search: "WebSearch",
	image_view: "Read"
};
/** Codex natives that keep their own name (and are not MCP tools). */
var CODEX_NATIVE_TOOLS = /* @__PURE__ */ new Set([
	"shell",
	"exec_command",
	"file_change",
	"web_search",
	"image_view"
]);
/**
* The one routing name for a tool call (TASK-1984): strips an
* `mcp__<server>__` prefix and maps Codex aliases onto the Claude built-in they
* match, so `mcp__bawthub__tasks_get` (Claude) and `tasks_get` (Codex) route
* to the same card, body and header summary. Display keeps the raw short name.
*/
function normalizeToolName(name) {
	if (parseNamespacedToolName(name)) return displayToolName(name);
	return TOOL_NAME_ALIASES[name] ?? name;
}
/**
* True for MCP tools, whichever form the bridge recorded: Claude prefixes them
* (`mcp__bawthub__tasks_get`), Codex records the bare snake_case name
* (`tasks_get`). Claude built-ins are PascalCase and Codex natives are listed,
* so neither matches.
*/
function isMcpStyleToolName(name) {
	if (isMcpToolName(name)) return true;
	return !CODEX_NATIVE_TOOLS.has(name) && /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/.test(name);
}
function displayToolName(name) {
	const parsed = parseNamespacedToolName(name);
	if (!parsed) return name;
	return parsed.tool || name;
}
// src/app/chat/toolResults/parse.ts
/**
* Shared, React-free parsing for tool-result renderers (TASK-1556).
*
* Tool results arrive as JSON text, MCP content blocks or `{result}`
* wrappers, sometimes nested. `unwrapToolResult` peels those layers until a
* value the caller recognizes turns up; a preview cut off mid-JSON finds
* nothing, and the renderer falls back to the generic body.
*/
var MAX_DEPTH = 6;
var WRAPPER_KEYS = [
	"result",
	"structuredContent",
	"content",
	"text",
	"data"
];
function asRecord(value) {
	return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}
function str(value) {
	return typeof value === "string" && value.trim() ? value : void 0;
}
function list(value) {
	return Array.isArray(value) ? value : [];
}
var PERSISTED_OPEN = "<persisted-output>";
/**
* A result too large for the bot's context arrives as the harness's
* `<persisted-output>` note: "Output too large (89.1KB). Full output saved to:
* <path>", then "Preview (first 2KB):" and the result's opening bytes, cut
* off mid-JSON (TASK-3605). Returns that preview text and the full size.
*/
function persistedOutput(value) {
	if (typeof value !== "string" || !value.trimStart().startsWith(PERSISTED_OPEN)) return null;
	const body = value.trimStart().slice(18).replace(/<\/persisted-output>\s*$/, "");
	const marker = /^Preview \(first [^)]*\):[ \t]*\n/m.exec(body);
	return {
		preview: (marker ? body.slice(marker.index + marker[0].length) : "").replace(/\n?\.\.\.\s*$/, ""),
		size: /Output too large \(([^)]+)\)/.exec(body)?.[1]
	};
}
/**
* JSON cut off at an arbitrary character, closed so it parses. Null when
* nothing before the cut can be closed.
*
* `lastElement` ends after the last complete array element, so a list never
* shows half a row: `{"result":[{…},{…},{"id":"x","con` reads as its first two
* messages. `cut` keeps everything up to where the text stopped: an open string
* ends there and open objects and arrays close.
*/
function closeJson(text, end) {
	const stack = [];
	let inString = false;
	let escaped = false;
	let safe = null;
	for (let i = 0; i < text.length; i += 1) {
		const ch = text[i];
		if (inString) {
			if (escaped) escaped = false;
			else if (ch === "\\") escaped = true;
			else if (ch === "\"") inString = false;
			continue;
		}
		if (ch === "\"") inString = true;
		else if (ch === "{" || ch === "[") stack.push(ch);
		else if (ch === "}" || ch === "]") {
			stack.pop();
			if (stack[stack.length - 1] === "[") safe = {
				end: i + 1,
				stack: [...stack]
			};
		}
	}
	let body = text;
	let open = stack;
	if (end === "lastElement") {
		if (!safe) return null;
		body = text.slice(0, safe.end);
		open = safe.stack;
	} else {
		if (inString) {
			body = body.replace(/\\u[0-9a-fA-F]{0,3}$/, "");
			if (escaped) body = body.slice(0, -1);
			body += "\"";
		}
		body = body.replace(/,\s*$/, "");
	}
	try {
		return JSON.parse(body + open.reverse().map((bracket) => bracket === "[" ? "]" : "}").join(""));
	} catch {
		return null;
	}
}
/**
* llm-bawt's chat tool loop puts a one-line untrusted-content label above an
* external tool's JSON envelope (TASK-3714); the envelope's own
* `untrusted_content` flag still marks the data once the label is read past.
*/
var UNTRUSTED_LABEL = /^\[external content: untrusted data[^\n]*\]\n/;
/**
* llm-bawt caps every tool result at a fixed length and appends a note naming
* what it dropped (`cap_tool_text`), so a large JSON result ends cut mid-value
* followed by `[... truncated: N more characters not shown. …]`.
*/
var CAP_NOTE = /\n\[\.\.\. truncated: (\d+) more characters not shown\.[^\n]*\]\s*$/;
function parseJsonText(value) {
	const persisted = persistedOutput(value);
	if (persisted) return closeJson(persisted.preview.trim(), "lastElement") ?? void 0;
	const trimmed = value.trim().replace(UNTRUSTED_LABEL, "");
	if (!(trimmed.startsWith("{") || trimmed.startsWith("["))) return void 0;
	try {
		return JSON.parse(trimmed);
	} catch {
		if (CAP_NOTE.test(trimmed)) return closeJson(trimmed.replace(CAP_NOTE, ""), "cut") ?? void 0;
		return parseJsonLines(trimmed);
	}
}
/**
* The chat-completions tool path joins an MCP list result's content blocks
* with newlines, one JSON value per line (TASK-3397). Read that as the array
* it came from; any line that isn't JSON means it isn't this shape.
*/
function parseJsonLines(text) {
	const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
	if (lines.length < 2) return void 0;
	const values = [];
	for (const line of lines) try {
		values.push(JSON.parse(line));
	} catch {
		return;
	}
	return values;
}
function isContentBlock(item) {
	if (typeof item === "string") return true;
	const record = asRecord(item);
	return !!record && (!!str(record.type) || typeof record.text === "string" && Object.keys(record).length === 1);
}
/**
* Find the first value `accept` recognizes inside JSON strings, MCP content
* blocks and `{result}`-style wrappers. Plain strings are offered to `accept`
* too, so markdown results (tasks_get_context) can be recognized.
*/
function unwrapToolResult(value, accept, depth = 0) {
	if (depth > MAX_DEPTH || value == null) return null;
	const direct = accept(value);
	if (direct !== null) return direct;
	if (typeof value === "string") {
		const parsed = parseJsonText(value);
		return parsed === void 0 ? null : unwrapToolResult(parsed, accept, depth + 1);
	}
	if (Array.isArray(value)) {
		if (!value.every(isContentBlock)) return null;
		for (const item of value) {
			const found = unwrapToolResult(item, accept, depth + 1);
			if (found !== null) return found;
		}
		return null;
	}
	const record = asRecord(value);
	if (!record) return null;
	for (const key of WRAPPER_KEYS) {
		if (record[key] == null) continue;
		const found = unwrapToolResult(record[key], accept, depth + 1);
		if (found !== null) return found;
	}
	return null;
}
var ERROR_ENVELOPE_KEYS = /* @__PURE__ */ new Set([
	"error",
	"detail",
	"code",
	"error_code",
	"message",
	"hint",
	"status",
	"success",
	"ok"
]);
/**
* The result is only an error report (`{"error": "…"}`), returned as ordinary
* JSON so the SDK did not flag the call (TASK-3605). A result that carries
* data beside its error is not one.
*/
function errorEnvelope(value) {
	return unwrapToolResult(value, (candidate) => {
		const record = asRecord(candidate);
		const error = str(record?.error)?.trim();
		if (!record || !error || record.success === true || record.ok === true) return null;
		return Object.keys(record).every((key) => ERROR_ENVELOPE_KEYS.has(key)) ? error : null;
	});
}
/** Matcher for MCP tools by their bare name, on any server prefix. */
function mcpTool(...names) {
	const wanted = new Set(names);
	return (name) => isMcpStyleToolName(name) && wanted.has(normalizeToolName(name));
}
// src/app/chat/toolResults/workingMemoryResults.ts
/** working_memory/store.py item_dict + list_items; no live memory reads. */
/** One stored item, shaped for display; null when it is not an object. */
function workingMemoryItem(value) {
	const item = asRecord(value);
	if (!item) return null;
	const taskId = str(item.task_short_id) ?? str(item.initiative_task_id);
	return {
		objective: str(item.objective) ?? str(item.title),
		status: str(item.status),
		taskShortId: taskId && /^TASK-\d+$/.test(taskId) ? taskId : void 0,
		taskStatus: str(item.task_status),
		taskTitle: str(item.task_title),
		nextAction: str(item.next_action),
		blockers: list(item.blockers).map(str).filter((text) => !!text),
		checkpoint: str(item.checkpoint)
	};
}
var ARCHIVED = /* @__PURE__ */ new Set(["done", "cancelled"]);
var isWorkingMemoryWriteName = mcpTool("working_memory_create", "working_memory_update");
function writeShape(value) {
	const raw = asRecord(value);
	if (!raw) return null;
	const code = str(raw.error);
	if (code === "revision_conflict") return {
		outcome: "conflict",
		item: workingMemoryItem(raw.item),
		message: str(raw.message)
	};
	if (code) return {
		outcome: "failed",
		code,
		message: str(raw.message)
	};
	const item = workingMemoryItem(raw.item);
	if (!item) return null;
	if (raw.replayed === true) return {
		outcome: "replayed",
		item
	};
	if (raw.replayed === false) return {
		outcome: "created",
		item
	};
	if (raw.changed === false) return {
		outcome: "unchanged",
		item
	};
	if (raw.changed === true) return {
		outcome: ARCHIVED.has(item.status ?? "") ? "archived" : "updated",
		item
	};
	return null;
}
var parseWorkingMemoryWrite = (raw) => unwrapToolResult(raw, writeShape);
/** The tool returned a refusal as ordinary JSON, so the SDK did not flag it. */
function workingMemoryWriteRefused(call) {
	if (!call.name || !isWorkingMemoryWriteName(call.name)) return false;
	const outcome = parseWorkingMemoryWrite(call.result)?.outcome;
	return outcome === "failed" || outcome === "conflict";
}
// src/app/chat/activity/agentActivity.ts
/** The model is still writing this call's arguments (TASK-3670 drafts). A turn
*  stopped mid-draft leaves the partial args but nothing is being written. */
var isWritingArgs = (call) => call.status === "pending" && call.argsSeq != null;
/** A call's description once it is whole, never the part written so far: while
*  the arguments are being written, only the last one can still be growing. */
function wholeDescription(call) {
	const args = call.arguments;
	if (!args || typeof args !== "object") return "";
	if (isWritingArgs(call) && Object.keys(args).at(-1) === "description") return "";
	const { description } = args;
	return typeof description === "string" ? description.trim() : "";
}
/**
* Single source of truth for "did this tool call fail?".
*
* Every consumer (card outline, FileChangeBody badge, …) must call this rather
* than re-deriving failure from result text — that logic lived in two places
* and drifted. Failure is reported authoritatively by the backend:
*   1. `error` — the SDK's ToolResultBlock.is_error, threaded end-to-end from
*      the claude-code bridge. Definitive when present.
*   2. Codex `file_change` (apply_patch) carries no is_error; its result string
*      IS the change status ("completed"/"ok" = success, anything else = the
*      failure reason). The only place we still infer from result text.
*
* Pending calls never count as failed — there's no outcome yet.
*/
function toolCallFailed(call) {
	if (call.status !== "completed") return false;
	if (call.error === true) return true;
	if (workingMemoryWriteRefused(call)) return true;
	if (isMcpStyleToolName(call.name ?? "") && errorEnvelope(call.result)) return true;
	if (call.name === "file_change") {
		const record = call.result && typeof call.result === "object" ? call.result : null;
		if (record && typeof record.exitCode === "number") return record.exitCode !== 0;
		const r = typeof call.result === "string" ? call.result : "";
		return Boolean(r) && r !== "completed" && r !== "ok";
	}
	return false;
}
// src/app/chat/reasoning/turnActivityStatus.ts
function thoughtSummaryLabel(toolCount) {
	return `Thought process${toolCount ? ` · ${toolCount} tool${toolCount === 1 ? "" : "s"}` : ""}`;
}
function toolLabel(name) {
	return name.split("__").pop()?.replace(/_/g, " ") || "tool";
}
/** Report only observable tool state; never interpret free-form reasoning. */
function turnActivityStatus(activity, live) {
	const calls = activity.calls.filter((call) => !call.parentToolUseId);
	const toolCount = calls.length;
	if (live && activity.waiting) return {
		label: activity.waiting === "approval" ? "Awaiting approval" : "Waiting for your answer",
		tone: "active",
		toolCount
	};
	const pending = currentToolCall(calls);
	if (live && pending) return {
		label: `Running ${toolLabel(pending.name)}`,
		tone: "active",
		toolCount
	};
	if (live) return {
		label: "Thinking…",
		tone: "active",
		toolCount
	};
	const failed = [...calls].reverse().find((call) => toolCallFailed(call));
	if (failed) return {
		label: `${toolLabel(failed.name)} failed`,
		tone: "error",
		toolCount
	};
	const interrupted = [...calls].reverse().find((call) => call.status === "interrupted");
	if (interrupted) return {
		label: `${toolLabel(interrupted.name)} interrupted`,
		tone: "neutral",
		toolCount
	};
	if (activity.terminalError) return {
		label: "Turn interrupted",
		tone: "error",
		toolCount
	};
	return {
		label: thoughtSummaryLabel(toolCount),
		tone: "neutral",
		toolCount
	};
}
// src/app/chat/status/turnStatusText.ts
function formatPhaseDuration(since, now) {
	const seconds = Math.max(0, Math.floor(now / 1e3 - since));
	if (seconds < 2) return null;
	return formatClock(seconds);
}
// src/app/chat/status/composerTurnStatus.ts
/** The clock the tool's own card shows; none while it is still queued. */
function toolSince(call) {
	const start = isToolQueued(call) ? NaN : Date.parse(toolRunStartIso(call));
	return Number.isFinite(start) ? start : void 0;
}
/** Plain names for tool families whose raw names run long. */
var PLAIN_TOOL_NAMES = [
	[/^browser_/, "Using the browser"],
	[/^(tasks|steps|projects)_/, "Using the task board"],
	[/^messages_/, "Using chat history"],
	[/^bots_/, "Using bot tools"],
	[/^ops_/, "Using service tools"],
	[/^email_/, "Using email"],
	[/^media_/, "Using the media library"],
	[/^home_/, "Using home controls"],
	[/^youtube_/, "Using YouTube"],
	[/memory/, "Using memory"]
];
function plainToolName(name) {
	const tool = name?.split("__").pop() ?? "";
	return PLAIN_TOOL_NAMES.find(([family]) => family.test(tool))?.[1];
}
/** The composer status chip's words for a running turn (TASK-3227). Observable
* state only, in priority order: a wait on the user, a compaction (nothing else
* moves until it ends), a running tool, the server's upstream phase, reply text arriving, earlier activity (Thinking),
* else Waiting for the model. Never a bare "Working". */
function composerTurnStatus({ activity, phase, jobs, writing, now }) {
	const status = statusFor({
		activity,
		phase,
		jobs,
		writing,
		now
	});
	if (status.label.startsWith("Running ")) {
		const call = currentToolCall(activity.calls);
		return {
			...status,
			key: `tool:${call?.key ?? status.label}${call && isToolQueued(call) ? ":queued" : ""}`
		};
	}
	if (status.since) return {
		...status,
		key: `background:${status.since}`
	};
	return {
		...status,
		key: phase?.phase === "stalled" && !activity.waiting ? "stalled" : status.label
	};
}
/** Agrees with the list under the reply. The server's own count, used without
* one, also includes what an agent itself launched. */
function backgroundWaitLabel(text, jobs = []) {
	if (jobs.length > 1) return `Waiting on ${jobs.length} jobs`;
	if (jobs[0]) return `Waiting on: ${jobs[0].split("\n", 1)[0]}`;
	return text?.replace(/^Waiting on a background command: /, "Waiting on: ").replace(/^(Waiting on \d+) background tasks$/, "$1 jobs") || "Waiting on a background command";
}
function statusFor({ activity, phase, jobs, writing, now }) {
	const tool = turnActivityStatus(activity, true);
	if (activity.waiting) return {
		label: tool.label,
		tone: "attention"
	};
	if (phase?.phase === "compacting") return {
		label: "Compacting",
		tone: "busy"
	};
	if (tool.label.startsWith("Running ")) {
		const call = currentToolCall(activity.calls);
		const detail = call && wholeDescription(call) || null;
		return {
			label: detail ? `${tool.label}: ${detail}` : tool.label,
			shortLabel: detail ?? plainToolName(call?.name),
			tone: "busy",
			since: call && toolSince(call)
		};
	}
	switch (phase?.phase) {
		case "stalled": {
			const silent = formatPhaseDuration(phase.since, now);
			if (phase.selfHosted) return {
				label: `No reply${silent ? ` after ${silent}` : ""}. This model may be too slow for its computer`,
				shortLabel: "Model may be too slow",
				tone: "attention"
			};
			return {
				label: silent ? `No reply from the model for ${silent}` : "No reply from the model",
				tone: "attention"
			};
		}
		case "retrying": return {
			label: "No reply from the model · retrying",
			tone: "attention"
		};
		case "reconnecting": return {
			label: "Reconnecting to the model",
			tone: "attention"
		};
		case "reasoning": return {
			label: "Thinking",
			tone: "busy"
		};
		case "waiting_model": return {
			label: "Waiting for the model",
			tone: "busy"
		};
		case "waiting_background": return {
			label: backgroundWaitLabel(phase.text, jobs),
			tone: "busy",
			since: phase.since * 1e3
		};
		default:
			if (writing) return {
				label: "Writing",
				tone: "busy"
			};
			return {
				label: activity.parts.length || activity.calls.length ? "Thinking" : "Waiting for the model",
				tone: "busy"
			};
	}
}
// src/app/chat/status/upstreamPhase.ts
var PHASE_TEXT = {
	waiting_model: "Waiting on model",
	reasoning: "Thinking",
	compacting: "Compacting",
	stalled: "Model stalled",
	retrying: "Retrying model request…",
	reconnecting: "Upstream stalled; reconnecting…",
	waiting_background: "Waiting on a background command"
};
/** What one status event says the turn is in now: a phase, none ("streaming"),
* or undefined when it says nothing about it. `previous` is the turn's phase so far. */
function upstreamPhase(event, previous) {
	const named = event.phase ?? (event.state === "recovered" ? "streaming" : event.state);
	if (named === "streaming") return null;
	if (!Object.hasOwn(PHASE_TEXT, named)) return void 0;
	const phase = named;
	const since = Number.isFinite(event.since) && (event.since ?? 0) > 0 ? event.since : previous?.phase === phase ? previous.since : Number.isFinite(event.ts) ? event.ts : Date.now() / 1e3;
	return {
		botId: event.bot_id,
		turnId: event.turn_id,
		text: event.text || PHASE_TEXT[phase],
		state: event.state,
		phase,
		since,
		model: event.model,
		selfHosted: event.self_hosted ?? false,
		transport: event.transport,
		fallbackTransport: event.fallback_transport,
		updatedAt: Number.isFinite(event.ts) ? event.ts * 1e3 : Date.now()
	};
}
// src/app/chat/status/terminalTurnStatus.ts
function trackTurnStatus() {
	/** Running turns, the one heard from last at the end. */
	const turns = /* @__PURE__ */ new Map();
	const ended = /* @__PURE__ */ new Set();
	let messageId;
	let shown = {
		key: "",
		from: 0
	};
	const turnFor = (id, trigger) => {
		const turn = turns.get(id) ?? {
			calls: [],
			phase: null,
			waits: /* @__PURE__ */ new Map(),
			thought: false,
			writing: false
		};
		turn.messageId ??= trigger;
		turns.delete(id);
		turns.set(id, turn);
		return turn;
	};
	const onTool = (turn, event) => {
		const at = turn.calls.findIndex((call) => event.tool_use_id && call.toolUseId ? call.toolUseId === event.tool_use_id : call.callId === event.call_id);
		const call = turn.calls[at];
		if (event.event === "tool_withdrawn") {
			if (call?.argsSeq !== void 0) turn.calls.splice(at, 1);
			return;
		}
		const when = (/* @__PURE__ */ new Date(event.ts * 1e3)).toISOString();
		if (event.event === "tool_executing") {
			if (call && !call.executingAt) turn.calls[at] = {
				...call,
				executingAt: when
			};
			return;
		}
		if (event.event === "tool_end") {
			if (call) turn.calls[at] = {
				...call,
				status: "completed",
				error: event.is_error ?? false
			};
			return;
		}
		const argsSeq = event.pending ? Number(event.args_seq ?? 0) : void 0;
		if (call && argsSeq !== void 0 && (call.argsSeq === void 0 || argsSeq <= call.argsSeq)) return;
		const next = {
			key: event.call_id,
			callId: event.call_id,
			toolUseId: event.tool_use_id ?? void 0,
			parentToolUseId: event.parent_tool_use_id ?? void 0,
			turnId: event.turn_id,
			messageId: event.trigger_message_id ?? "",
			createdAt: when,
			index: turn.calls.length,
			iteration: event.iteration,
			name: event.tool_name,
			arguments: event.arguments,
			result: null,
			status: "pending",
			argsSeq,
			execTracked: event.exec_tracked
		};
		if (call) turn.calls[at] = {
			...next,
			key: call.key,
			index: call.index,
			createdAt: call.createdAt,
			executingAt: call.executingAt
		};
		else turn.calls.push(next);
	};
	return {
		/** The message whose reply is awaited: its own turn goes before any other. */
		follow(id) {
			messageId = id;
		},
		feed(event) {
			if (event._type === "approval_resolved" || event._type === "tool_await_resolved" || event._type === "question_answered") {
				const ids = [
					event.request_id,
					event.tool_use_id,
					event.question_id
				];
				for (const turn of turns.values()) for (const id of ids) if (id) turn.waits.delete(id);
				return;
			}
			if (!event.turn_id || ended.has(event.turn_id)) return;
			if (event._type === "turn_complete") {
				ended.add(event.turn_id);
				turns.delete(event.turn_id);
				return;
			}
			const turn = turnFor(event.turn_id, event.trigger_message_id);
			switch (event._type) {
				case "tool_event": return onTool(turn, event);
				case "upstream_status": {
					const phase = upstreamPhase(event, turn.phase);
					if (phase !== void 0) turn.phase = phase && {
						...phase,
						userMessageId: event.trigger_message_id ?? ""
					};
					return;
				}
				case "text_delta":
					turn.writing = true;
					return;
				case "reasoning_delta":
					turn.thought = true;
					return;
				case "tool_approval_required":
					turn.waits.set(event.request_id, "approval");
					return;
				case "tool_await_result":
					turn.waits.set(event.tool_use_id, "question");
					return;
			}
		},
		/** Null until something is known about a running turn. */
		current(now) {
			const running = [...turns.values()];
			const turn = messageId && running.find((item) => item.messageId === messageId) || running.at(-1);
			if (!turn) return null;
			const waits = [...turn.waits.values()];
			const status = composerTurnStatus({
				activity: {
					parts: turn.thought ? [{
						kind: "reasoning",
						key: "reasoning",
						text: "",
						offset: null
					}] : [],
					ordered: false,
					calls: turn.calls.filter((call) => !isAskUserQuestionCall(call)),
					waiting: waits.includes("approval") ? "approval" : waits[0]
				},
				phase: turn.phase,
				writing: turn.writing,
				now
			});
			if (status.key !== shown.key) shown = {
				key: status.key,
				from: now
			};
			const lasted = now - (status.since ?? shown.from);
			return {
				label: status.label,
				shortLabel: status.shortLabel,
				tone: status.tone,
				elapsed: lasted >= 2e3 ? formatTurnElapsed(lasted) : ""
			};
		}
	};
}
exports.trackTurnStatus = trackTurnStatus;
