import { senderName } from "@/lib/bots/senderName";
import { cronText, dayAndTimeHere } from "@/lib/comingUp";
import { lookAtFullText } from "@/lib/lookAt";
import type { ToolActivityCall } from "../activity/agentActivity";
import { looksLikeInternalId, normalizeToolName } from "../toolPresentation";
import { parseRecallRequest } from "../recallResult";
import { humanize, toolArgs, type Json } from "./parse";

type Format = (value: unknown, args: Json) => string | undefined;
type Field = readonly [key: string, label: string, format?: Format];
/** `action` captions a request with no field to show; fields run main one first (TASK-3934). */
type Spec = { action: string; fields: readonly Field[] };

const yesNo: Format = value => typeof value === "boolean" ? (value ? "Yes" : "No") : undefined;
/** Filters that are off by default only matter when turned on (TASK-3605). */
const onlyYes: Format = value => (value === true ? "Yes" : undefined);
const words: Format = value => typeof value === "string" && value.trim()
  ? (/^[a-z][a-z_-]*$/i.test(value) ? humanize(value) : value) : undefined;
const sender: Format = value => typeof value === "string" && value.trim() ? senderName(value) : undefined;
/** "Tomorrow at 10:00 AM", on the clock of the time zone the request names, else the reader's. */
const dayAndClock: Format = (value, args) => typeof value === "string"
  ? dayAndTimeHere(value.trim(), (typeof args.timezone === "string" && args.timezone.trim()) || undefined) ?? value : undefined;
const cronWords: Format = value => typeof value === "string" ? cronText(value) ?? value : undefined;
const present = (label: string): Format => value => typeof value === "string" && value.trim() ? label : undefined;
const lookAtItems: Format = value => Array.isArray(value)
  ? (value.length === 0 ? "Clear the list" : value.map(lookAtFullText).filter(Boolean).join("\n") || undefined)
  : undefined;
const RECALL_SOURCES: Readonly<Record<string, string>> = {
  messages: "Messages", memories: "Memories", tasks: "Tasks", task_details: "Task details",
  tool_evidence: "Tool activity", tool_args: "Attempted commands",
};
const recallSources: Format = value => Array.isArray(value)
  ? value.filter((v): v is string => typeof v === "string" && v.trim() !== "")
    .map(v => Object.hasOwn(RECALL_SOURCES, v) ? RECALL_SOURCES[v] : v).join(", ") || undefined
  : undefined;
const windowFields = [["before", "Messages before"], ["after", "Messages after"]] as const;
// TASK-3605: character budgets and offsets are paging, not what was asked.
const detailFields = [
  ["task_id", "Task"], ["path", "Section"], ["cursor", "Page", present("Continue review pages")],
] as const;

const SEARCH: Spec = { action: "Search", fields: [
  ["query", "Search"], ["source", "Source", words], ["within", "Within"], ["recency", "From the past", words], ["sort", "Order", words],
  ["min_popularity", "Popularity at least"], ["depth", "Depth", words], ["output", "Show", words], ["max_results", "Result limit"],
] };

// An allowlist of public, meaningful fields, not a walk over arbitrary arguments.
// In particular: no ops args bag, continuations, version tokens, or idempotency keys.
const SPECS = {
  context_recall: { action: "Recall earlier context", fields: [
    ["query", "Question"], ["sources", "Sources", recallSources], ["task_ids", "Tasks"],
    ["output_tokens", "Output token limit"], ["handle", "Page", present("Expand earlier recall")],
  ] },
  tasks_board: { action: "Open the task board", fields: [
    ["q", "Search"], ["view", "Board view", words], ["updated", "Updated within"], ["bot", "Assigned bot"],
    ["project", "Project"], ["priority", "Priority", words], ["waiting", "Waiting on", words],
    ["rows", "Lanes to include", words], ["limit", "Rows per lane"],
  ] },
  tasks_list: { action: "List tasks", fields: [
    ["q", "Search"], ["status", "Status", words], ["project_id", "Project"], ["focused", "Focused only", onlyYes],
    ["archived", "Archived", onlyYes], ["detail", "Include details", onlyYes], ["limit", "Task limit"],
  ] },
  tasks_search_semantic: { action: "Find related tasks", fields: [["query", "Search"], ["limit", "Match limit"]] },
  tasks_get: { action: "Read a task", fields: detailFields },
  tasks_get_context: { action: "Read a task briefing", fields: detailFields },
  working_memory_list: { action: "List working memory", fields: [["include_archived", "Include archived items", yesNo]] },
  working_memory_create: { action: "Create a working-memory item", fields: [
    ["objective", "Objective"], ["next_action", "Next action"], ["status", "Status", words],
    ["priority", "Priority"], ["kind", "Item type", words], ["initiative_task_id", "Linked task"],
  ] },
  working_memory_update: { action: "Update a working-memory item", fields: [
    ["item_id", "Item"], ["objective", "Objective"], ["next_action", "Next action"], ["checkpoint", "Checkpoint"],
    ["blockers", "Blockers"], ["status", "Status", words], ["priority", "Priority"], ["clear", "Clear fields"],
    ["expected_revision", "Expected revision"],
  ] },
  messages_find: { action: "Find messages", fields: [
    ["query", "Search"], ["bot", "Bot"], ["speaker", "Speaker", words], ["since", "From"], ["until", "Through"],
    ["handle", "Page", present("Continue earlier search")],
  ] },
  messages_context: { action: "Read surrounding messages", fields: [
    ["id", "Anchor message"], ["card_ref", "Search result"], ["bot", "Bot"], ["focus", "Focus terms"],
    ...windowFields, ["cursor", "Page", present("Continue surrounding messages")],
  ] },
  messages_get_by_id: { action: "Read a message by ID", fields: [["message_id", "Message"], ["bot_id", "Bot"], ...windowFields] },
  // TASK-3260: plain message lists.
  messages_get: { action: "Read recent messages", fields: [["bot_id", "Bot"], ["since_seconds", "Within seconds"], ["limit", "Message limit"]] },
  messages_preview_recent: { action: "Preview recent messages", fields: [["bot_id", "Bot"], ["count", "Messages"]] },
  messages_search_all: { action: "Search all messages", fields: [["query", "Search"], ["bot_id", "Bot"], ["since", "From"], ["n_results", "Result limit"]] },
  messages_add: { action: "Add a message", fields: [["content", "Content"], ["role", "Role", words], ["bot_id", "Bot"]] },
  ops_run: { action: "Run an operation", fields: [["operation", "Operation"]] },
  ops_job_status: { action: "Check an operation job", fields: [["job_id", "Job"]] },
  bots_list_available: { action: "List available bots", fields: [
    ["tag", "Tag"], ["capability", "Capability"], ["location", "Location"], ["detail", "Level of detail", words],
    ["include_state", "Include live state", yesNo],
  ] },
  ToolSearch: { action: "Find available tools", fields: [["query", "Search"], ["max_results", "Match limit"]] },
  // TASK-2622: browser, web and media tools.
  browser_navigate: { action: "Open a page", fields: [["url", "Address"]] },
  browser_navigate_back: { action: "Go back a page", fields: [] },
  browser_take_screenshot: { action: "Take a screenshot", fields: [["element", "Element"], ["fullPage", "Full page", yesNo]] },
  browser_run_code_unsafe: { action: "Run browser code", fields: [["code", "Code"]] },
  browser_run_code: { action: "Run browser code", fields: [["code", "Code"]] },
  browser_evaluate: { action: "Run a script on the page", fields: [["element", "Element"], ["function", "Script"]] },
  browser_resize: { action: "Resize the browser", fields: [["width", "Width"], ["height", "Height"]] },
  browser_snapshot: { action: "Read the page structure", fields: [["depth", "Depth"]] },
  browser_click: { action: "Click", fields: [["element", "Element"], ["target", "Target"], ["button", "Button", words], ["doubleClick", "Double click", yesNo]] },
  browser_hover: { action: "Hover", fields: [["element", "Element"], ["target", "Target"]] },
  browser_type: { action: "Type text", fields: [["text", "Text"], ["element", "Element"], ["submit", "Submit", yesNo]] },
  browser_press_key: { action: "Press a key", fields: [["key", "Key"]] },
  browser_wait_for: { action: "Wait", fields: [["time", "Seconds"], ["text", "Text to appear"], ["textGone", "Text to disappear"]] },
  browser_tabs: { action: "Manage tabs", fields: [["action", "Action", words], ["index", "Tab"]] },
  browser_console_messages: { action: "Read console messages", fields: [["level", "Level", words]] },
  browser_network_requests: { action: "List network requests", fields: [["filter", "Filter"]] },
  browser_close: { action: "Close the browser page", fields: [] },
  web_search: SEARCH,
  WebSearch: SEARCH, // an agent's own search, and the name a chat bot's web_search is read under
  // Retired; kept for searches already in the chat history.
  x_search: { action: "Search X posts", fields: [["query", "Search"], ["max_results", "Result limit"], ["sort_order", "Order", words]] },
  md: { action: "Read a web page", fields: [["url", "Address"], ["q", "Focus"]] },
  crawl: { action: "Crawl web pages", fields: [["urls", "Addresses"]] },
  attachment_get: { action: "Read an attachment", fields: [["ref", "Attachment"], ["max_images", "Image limit"]] },
  speech_generate: { action: "Generate speech", fields: [["text", "Text"], ["voice", "Voice"]] },
  generate_image: { action: "Generate an image", fields: [["prompt", "Prompt"], ["reference_asset_id", "Reference image"], ["size", "Size"]] },
  media_lookup: { action: "Look up a title", fields: [["query", "Search"], ["kind", "Kind", words], ["limit", "Match limit"]] },
  media_pipeline_status: { action: "Check a title's download status", fields: [["query", "Title"], ["kind", "Kind", words]] },
  media_queue: { action: "Read the download queue", fields: [["limit_per_service", "Items per service"]] },
  media_history: { action: "Read download history", fields: [["kind", "Kind", words], ["event", "Event", words], ["limit", "Limit"]] },
  media_library_stats: { action: "Read library totals", fields: [] },
  media_add: { action: "Add to the library", fields: [
    ["query", "Title"], ["external_id", "Catalog ID"], ["kind", "Kind", words], ["quality_profile", "Quality"],
    ["search_now", "Search now", yesNo], ["monitor", "Monitor", words],
  ] },
  home_audio_devices: { action: "List speakers", fields: [] },
  home_audio_enqueue: { action: "Announce on a speaker", fields: [["text", "Text"], ["target", "Speaker"], ["voice", "Voice"]] },
  home_audio_status: { action: "Check an announcement", fields: [["job_id", "Announcement"]] },
  home_audio_cancel: { action: "Cancel an announcement", fields: [["job_id", "Announcement"]] },
  home_look_at: { action: "Read or set the Look at list", fields: [["items", "Items", lookAtItems]] },
  profile: { action: "Use a profile", fields: [
    ["action", "Action", words], ["entity_type", "Profile type", words], ["entity_id", "Profile"], ["category", "Category"],
    ["key", "Attribute"], ["value", "Value"],
  ] },
  bots_deliveries_list: { action: "List bot deliveries", fields: [
    ["target_bot_id", "To"], ["sender_bot_id", "From", sender], ["task_id", "Task"], ["status", "Status", words],
    ["since_minutes", "Within minutes"], ["active_only", "Active only", yesNo],
  ] },
  bots_delivery_get: { action: "Read a delivery", fields: [["delivery_id", "Delivery"]] },
  bots_delivery_cancel: { action: "Cancel a delivery", fields: [["delivery_id", "Delivery"]] },
  schedule_wakeup: { action: "Manage wake-ups", fields: [
    ["action", "Action", words], ["label", "Label"], ["in_minutes", "In minutes"], ["at", "At", dayAndClock], ["timezone", "Time zone"],
    ["cron", "Repeat", cronWords], ["for_user", "For you", yesNo], ["ring", "Ring phone", yesNo],
    ["task_id", "Task"], ["target_bot_id", "Bot"], ["schedule_id", "Wake-up"],
  ] },
  ops_list_operations: { action: "List operations", fields: [["slug", "Operation"], ["include_disabled", "Include disabled", yesNo]] },
  ops_approvals_list: { action: "List ops approvals", fields: [["status", "Status", words]] },
  ops_approvals_get: { action: "Read an ops approval", fields: [["request_id", "Request"]] },
  ops_approval_resolve: { action: "Resolve an ops approval", fields: [
    ["request_id", "Request"], ["decision", "Decision", words], ["reason", "Reason"],
  ] },
  ops_approval_withdraw: { action: "Withdraw an ops approval", fields: [["request_id", "Request"], ["reason", "Reason"]] },
  ops_quiesce_ack: { action: "Acknowledge a quiesce", fields: [["status", "Status", words], ["note", "Note"]] },
  self_house: { action: "Check or move house", fields: [["action", "Action", words], ["house", "House"], ["pin", "Pin"]] },
  agent_context_health: { action: "Check context health", fields: [["bot_id", "Bot"], ["user_id", "User"]] },
  agent_context_reset: { action: "Reset agent context", fields: [
    ["bot_id", "Bot"], ["session_policy", "Session policy", words], ["reason", "Reason"],
  ] },
  activity_get: { action: "Read activity", fields: [["task_id", "Task"], ["project_id", "Project"], ["limit", "Event limit"]] },
  initiative_state: { action: "Initiative state", fields: [["action", "Action", words], ["task_id", "Task"]] },
  self_model: { action: "Check or switch model", fields: [["bot_id", "Bot"], ["action", "Action", words], ["endpoint_id", "Endpoint"]] },
  self_system_prompt: { action: "Read or edit the system prompt", fields: [["bot_id", "Bot"], ["action", "Action", words]] },
  self_tail: { action: "Read recent messages", fields: [["bot_id", "Bot"], ["count", "Message count"]] },
  self_recap: { action: "Recap recent work", fields: [["bot_id", "Bot"], ["hours", "Hours"]] },
  sessions_get: { action: "Read a session", fields: [["session_id", "Session"], ["bot_id", "Bot"]] },
  sessions_get_active: { action: "Read the active session", fields: [["bot_id", "Bot"], ["user_id", "User"]] },
  sessions_list: { action: "List sessions", fields: [
    ["bot_id", "Bot"], ["status", "Status", words], ["since", "From"], ["limit", "Session limit"],
  ] },
  sessions_rotate: { action: "Rotate the session", fields: [["bot_id", "Bot"]] },
  tool_calls: { action: "Look up tool calls", fields: [
    ["bot", "Bot"], ["tool_name", "Tool"], ["since", "From"], ["until", "Through"], ["id", "Call"],
    ["errors_only", "Errors only", yesNo], ["limit", "Call limit"],
  ] },
  monitors_list: { action: "List monitors", fields: [] },
  monitors_test: { action: "Test a monitor", fields: [["monitor", "Monitor"]] },
  monitors_upsert: { action: "Save a monitor", fields: [["monitor", "Monitor"]] },
  notifications_list: { action: "List notifications", fields: [
    ["bot_id", "Bot"], ["kind", "Kind", words], ["since", "From"], ["limit", "Notification limit"],
  ] },
  bots_route_message: { action: "Route a message", fields: [
    ["candidate_bot_ids", "Candidates"], ["session_policy", "Session policy", words], ["task_id", "Task"],
  ] },
  self_fwd: { action: "Forward recent messages", fields: [
    ["sender_bot_id", "From"], ["target_bot_id", "To"], ["count", "Message count"], ["force", "Force", yesNo],
  ] },
  agent_context_compact: { action: "Compact agent context", fields: [["bot_id", "Bot"]] },
  web_browse: { action: "Use a web browser", fields: [
    ["action", "Action", words], ["url", "Address"], ["target", "Target"], ["text", "Text"], ["x", "Across"], ["y", "Down"],
    ["amount", "Screens"], ["signed_in", "Signed-in browser", yesNo],
  ] },
  computer_use: { action: "Use the computer", fields: [["action", "Action", words], ["text", "Text"], ["x", "Across"], ["y", "Down"], ["computer", "Computer"]] },
  playground_read: { action: "Read the Playground", fields: [["query", "Search"], ["id", "Item"]] },
  playground_send: { action: "Send to Playground", fields: [["title", "Title"], ["kind", "Kind", words]] },
  monitors_mute: { action: "Mute a monitor", fields: [["monitor", "Monitor"], ["minutes", "Minutes"]] },
  sessions_close: { action: "Close a session", fields: [["session_id", "Session"], ["bot_id", "Bot"]] },
  sessions_get_or_create_active: { action: "Open the active session", fields: [["bot_id", "Bot"], ["user_id", "User"]] },
  notify_user: { action: "Notify the user", fields: [["title", "Title"], ["bot_id", "Bot"], ["urgency", "Urgency", words]] },
} satisfies Record<string, Spec>;

function scalar(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
}

const readableValue: Format = value => Array.isArray(value)
  ? value.map(scalar).filter(v => v !== undefined).join(", ") || undefined
  : scalar(value);

export function readableResultRequest(call: Pick<ToolActivityCall, "name" | "arguments">) {
  const tool = normalizeToolName(call.name);
  if (!Object.hasOwn(SPECS, tool)) return null;
  const spec: Spec = SPECS[tool as keyof typeof SPECS];
  let args: Json = toolArgs(call.arguments);
  // Old recall turns can have their argument envelope recorded as JSON text.
  if (tool === "context_recall" && typeof call.arguments === "string") {
    const request = parseRecallRequest(call.arguments);
    if (request) args = { query: request.query, sources: request.sources, task_ids: request.taskIds,
      handle: request.handle, output_tokens: request.outputTokens };
  }
  return {
    action: spec.action,
    fields: spec.fields.flatMap(([key, label, format = readableValue]) => {
      // Internal IDs (UUIDs, cuids, hashes) mean nothing to a reader; Raw keeps them.
      const value = Object.hasOwn(args, key) && !looksLikeInternalId(args[key]) ? format(args[key], args) : undefined;
      return value === undefined ? [] : [{ label, value }];
    }),
  };
}
