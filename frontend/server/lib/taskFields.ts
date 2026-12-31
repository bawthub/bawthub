/**
 * The plain fields of a task or project request body, checked before any
 * write: the same rules for create and edit, so a wrong value is a 400 that
 * names the field, never a database error or a silently cleared list.
 * Status, check links, image edits and focus have parsers of their own.
 */

import { TASK_PRIORITIES, TASK_STATUSES, type TaskPriority } from "@/lib/taskStatuses";
import { stringList } from "./taskImageEdits";
import { normalizeStatus } from "./statusValidation";
import { MAX_LABEL_LENGTH, normalizeLabel, normalizeLabels } from "@/lib/taskLabels";

type Mode = "create" | "edit";
type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };
type Body = Record<string, unknown>;

/** undefined = not given. On create, null also means not given. */
export interface TaskFields {
  title?: string;
  description?: string | null;
  outcome?: string | null;
  response?: string | null;
  imageUrls?: string[];
  priority?: TaskPriority;
  modelId?: string | null;
  projectId?: string | null;
  agentBotId?: string | null;
  coordinatorBotId?: string | null;
  planned?: boolean;
  /** Create only: an edit names what to add and remove, so no one's labels are lost to a stale list. */
  labels?: string[];
  labelsAdd?: string[];
  labelsRemove?: string[];
}

export interface ProjectFields {
  name?: string;
  description?: string | null;
  contextPrompt?: string;
  color?: string;
  icon?: string;
  agentBotId?: string | null;
}

class FieldError extends Error {}

function asBody(raw: unknown): Body {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new FieldError("The request body must be a JSON object");
  return raw as Body;
}

function parse<T>(raw: unknown, mode: Mode, read: (field: Reader) => T): Parsed<T> {
  try {
    return { ok: true, value: read(new Reader(asBody(raw), mode)) };
  } catch (error) {
    if (error instanceof FieldError) return { ok: false, error: error.message };
    throw error;
  }
}

class Reader {
  constructor(private readonly body: Body, private readonly mode: Mode) {}

  private given(name: string): unknown {
    const value = this.body[name];
    return value === null && this.mode === "create" ? undefined : value;
  }

  /** A name: required on create, never blank. */
  name(name: string): string | undefined {
    const value = this.given(name);
    if (value === undefined && this.mode === "create") throw new FieldError(`${name} is required`);
    if (value === undefined) return undefined;
    if (typeof value !== "string" || !value.trim()) {
      throw new FieldError(this.mode === "create" && value === "" ? `${name} is required` : `${name} must be non-empty text`);
    }
    return value;
  }

  text(name: string): string | undefined {
    const value = this.given(name);
    if (value !== undefined && typeof value !== "string") throw new FieldError(`${name} must be text`);
    return value;
  }

  textOrNull(name: string): string | null | undefined {
    const value = this.body[name];
    if (value !== undefined && value !== null && typeof value !== "string") throw new FieldError(`${name} must be text or null`);
    return value;
  }

  /** An id another record is named by; "" clears it, as null does. */
  id(name: string): string | null | undefined {
    const value = this.textOrNull(name);
    return value === "" ? null : value;
  }

  flag(name: string): boolean | undefined {
    const value = this.given(name);
    if (value !== undefined && typeof value !== "boolean") throw new FieldError(`${name} must be true or false`);
    return value;
  }

  strings(name: string): string[] | undefined {
    const value = this.given(name);
    if (value === undefined) return undefined;
    const list = stringList(name, value);
    if (!list.ok) throw new FieldError(list.error);
    return list.value;
  }

  /** Labels in their stored spelling. */
  labels(name: string, mode: Mode): string[] | undefined {
    if (this.mode !== mode && this.given(name) !== undefined) {
      throw new FieldError(mode === "create" ? `${name} can't replace a card's labels; send labelsAdd and labelsRemove` : `${name} is for editing; send labels`);
    }
    const list = this.strings(name);
    const long = list?.find((label) => normalizeLabel(label).length > MAX_LABEL_LENGTH);
    if (long !== undefined) throw new FieldError(`${name}: a label is at most ${MAX_LABEL_LENGTH} characters`);
    return list && normalizeLabels(list);
  }

  oneOf<T extends string>(name: string, allowed: readonly T[]): T | undefined {
    const choice = normalizeStatus(this.given(name), allowed, name);
    if (!choice.ok) throw new FieldError(choice.error);
    return choice.value;
  }
}

export function parseTaskFields(raw: unknown, mode: Mode): Parsed<TaskFields> {
  return parse(raw, mode, (field) => ({
    title: field.name("title"),
    description: field.textOrNull("description"),
    outcome: field.textOrNull("outcome"),
    response: field.textOrNull("response"),
    imageUrls: field.strings("imageUrls"),
    priority: field.oneOf("priority", TASK_PRIORITIES),
    modelId: field.id("modelId"),
    projectId: field.id("projectId"),
    agentBotId: field.id("agentBotId"),
    coordinatorBotId: field.id("coordinatorBotId"),
    planned: field.flag("planned"),
    labels: field.labels("labels", "create"),
    labelsAdd: field.labels("labelsAdd", "edit"),
    labelsRemove: field.labels("labelsRemove", "edit"),
  }));
}

/** What the caller read before deciding: the write is refused (409) when the card has moved since. */
export interface ExpectedTask {
  status?: string;
  coordinatorBotId?: string | null;
}

export function parseExpectedTask(raw: unknown): Parsed<ExpectedTask | undefined> {
  if (raw === undefined) return { ok: true, value: undefined };
  const parsed = parse(raw, "edit", (field) => ({
    status: field.oneOf("status", TASK_STATUSES),
    coordinatorBotId: field.id("coordinatorBotId"),
  }));
  return parsed.ok ? parsed : { ok: false, error: `expected: ${parsed.error}` };
}

export function parseProjectFields(raw: unknown, mode: Mode): Parsed<ProjectFields> {
  return parse(raw, mode, (field) => ({
    name: field.name("name"),
    description: field.textOrNull("description"),
    contextPrompt: field.text("contextPrompt"),
    color: field.text("color"),
    icon: field.text("icon"),
    agentBotId: field.id("agentBotId"),
  }));
}
