import { parseNavigationTarget } from "./targets";
import { isLauncherStyleKey } from "./styles";
import { isNavigationTone, isRecord, isToolsLauncherTone, NAVIGATION_ID_PATTERN as ID_PATTERN } from "./types";
import type {
  HomeMenuConfig,
  MainMenuConfig,
  NavCustomDestination,
  NavigationMenuKey,
  ToolsMenuConfig,
} from "./types";
const ICON_PATTERN = /^(lucide|nav):[A-Za-z][A-Za-z0-9]*$/;
const MAX_ROWS = 12;
const MAX_TILES = 100;
const MAX_MAIN_ITEMS = 200;
const MAX_MAIN_DEPTH = 3;

/** Where a main-menu entry sits relative to groups. */
interface GroupScope {
  /** Directly inside a group's member list. */
  inGroup: boolean;
  /** Anywhere below a hidden group or hidden link (both drop the subtree). */
  underHiddenGroup: boolean;
}

export interface NavigationValidationResult {
  ok: boolean;
  errors: string[];
}

interface MenuValidator {
  /** Label used in custom-reference errors. */
  itemLabel: string;
  validate(value: unknown, errors: string[]): void;
  /** Every item that carries a target, flattened; tolerant of malformed input. */
  items(value: unknown): unknown[];
}

const MENU_VALIDATORS: Record<NavigationMenuKey, MenuValidator> = {
  home: {
    itemLabel: "tile",
    validate: validateHome,
    items: (home) => isRecord(home) && Array.isArray(home.rows)
      ? home.rows.flatMap((row) => isRecord(row) && Array.isArray(row.items) ? row.items : [])
      : [],
  },
  main: {
    itemLabel: "main item",
    validate: validateMain,
    items: (main) => {
      const flatten = (items: unknown[]): unknown[] => items.flatMap((item) => [
        item,
        ...(isRecord(item) && Array.isArray(item.children) ? flatten(item.children) : []),
      ]);
      return isRecord(main) && Array.isArray(main.items) ? flatten(main.items) : [];
    },
  },
  tools: {
    itemLabel: "tools item",
    validate: validateTools,
    items: (tools) => isRecord(tools) && Array.isArray(tools.items) ? tools.items : [],
  },
};

export function validateMenuSave(menuKey: NavigationMenuKey, input: unknown): NavigationValidationResult {
  if (!isRecord(input)) return { ok: false, errors: ["Body must be a JSON object"] };
  const errors: string[] = [];
  const validator = MENU_VALIDATORS[menuKey];
  validateExpectedVersion(input.expectedVersion, errors);
  validator.validate(input[menuKey], errors);
  validateCustomDestinations(input.customDestinations, errors);
  const customIds = customIdSet(input.customDestinations);
  for (const item of validator.items(input[menuKey])) {
    validateCustomReference(item, customIds, errors, validator.itemLabel);
  }
  return { ok: errors.length === 0, errors };
}

function validateExpectedVersion(value: unknown, errors: string[]) {
  if (!Number.isInteger(value) || Number(value) < 0) {
    errors.push("expectedVersion must be a non-negative integer");
  }
}

function validateHome(value: unknown, errors: string[]): asserts value is HomeMenuConfig {
  if (!isRecord(value) || !Array.isArray(value.rows)) {
    errors.push("home.rows must be an array");
    return;
  }
  if (value.rows.length < 1 || value.rows.length > MAX_ROWS) {
    errors.push(`home must contain between 1 and ${MAX_ROWS} rows`);
  }
  const ids = new Set<string>();
  let tileCount = 0;
  value.rows.forEach((row, rowIndex) => {
    if (!isRecord(row)) {
      errors.push(`row ${rowIndex + 1} must be an object`);
      return;
    }
    validateId(row.id, `row ${rowIndex + 1}`, ids, errors);
    if (typeof row.label !== "string" || row.label.trim().length > 80) {
      errors.push(`row ${rowIndex + 1} label must be at most 80 characters`);
    }
    if (![1, 2, 3, 4].includes(Number(row.columns))) {
      errors.push(`row ${rowIndex + 1} columns must be between 1 and 4`);
    }
    if (row.tileSize !== "standard" && row.tileSize !== "compact") {
      errors.push(`row ${rowIndex + 1} has an invalid tile size`);
    }
    if (!Array.isArray(row.items)) {
      errors.push(`row ${rowIndex + 1} items must be an array`);
      return;
    }
    tileCount += row.items.length;
    row.items.forEach((item, itemIndex) => {
      if (!isRecord(item)) {
        errors.push(`tile ${itemIndex + 1} in row ${rowIndex + 1} must be an object`);
        return;
      }
      const label = `tile ${String(item.id ?? itemIndex + 1)}`;
      validateItemBase(item, label, ids, errors);
      validateOptionalText(item, "emoji", 32, label, errors);
      validateOptionalBoolean(item, "wide", label, errors);
      if (item.launcherStyle !== undefined && !isLauncherStyleKey(item.launcherStyle)) {
        errors.push(`${label} has an invalid launcher style`);
      }
    });
  });
  if (tileCount > MAX_TILES) errors.push(`home cannot contain more than ${MAX_TILES} tiles`);
}

function validateTools(value: unknown, errors: string[]): asserts value is ToolsMenuConfig {
  if (!isRecord(value) || !Array.isArray(value.items)) {
    errors.push("tools.items must be an array");
    return;
  }
  if (value.items.length < 1 || value.items.length > MAX_TILES) {
    errors.push(`tools must contain between 1 and ${MAX_TILES} items`);
  }
  const ids = new Set<string>();
  value.items.forEach((item, index) => {
    if (!isRecord(item)) {
      errors.push(`tools item ${index + 1} must be an object`);
      return;
    }
    const label = `tools item ${String(item.id ?? index + 1)}`;
    validateItemBase(item, label, ids, errors);
    validateOptionalText(item, "emoji", 32, label, errors);
    if (item.tone !== undefined && !isToolsLauncherTone(item.tone)) {
      errors.push(`${label} has an invalid launcher tone`);
    }
  });
}

function validateMain(value: unknown, errors: string[]): asserts value is MainMenuConfig {
  if (!isRecord(value) || !Array.isArray(value.items)) {
    errors.push("main.items must be an array");
    return;
  }
  if (value.items.length < 1) errors.push("main must contain at least one item");

  const ids = new Set<string>();
  let count = 0;
  let lockedNavigationCount = 0;

  // `depth` counts links only: a group sits inside one sibling list and does
  // not add a level (TASK-1356). Groups never nest, so one list holds at most
  // one group level and the rendered flyouts stay one deep.
  const visit = (raw: unknown, depth: number, position: string, scope: GroupScope) => {
    count += 1;
    if (!isRecord(raw)) {
      errors.push(`${position} must be an object`);
      return;
    }
    if (raw.kind !== undefined) {
      if (raw.kind !== "GROUP") {
        errors.push(`main item ${String(raw.id ?? position)} has an invalid kind`);
        return;
      }
      visitGroup(raw, depth, position, scope);
      return;
    }
    const label = `main item ${String(raw.id ?? position)}`;
    validateItemBase(raw, label, ids, errors);
    validateAppearance(raw, label);
    if (raw.activePath !== undefined && (typeof raw.activePath !== "string" || !isSafeInternalPath(raw.activePath))) {
      errors.push(`${label} has an invalid active path`);
    }
    validateOptionalBoolean(raw, "matchExact", label, errors);
    if (raw.shortcutId !== undefined && (typeof raw.shortcutId !== "string" || !ID_PATTERN.test(raw.shortcutId))) {
      errors.push(`${label} has an invalid shortcut`);
    }

    if (isRecord(raw.target) && raw.target.kind === "DESTINATION" && raw.target.destinationKey === "settings.navigation") {
      lockedNavigationCount += 1;
      if (raw.hidden) errors.push("settings.navigation cannot be hidden");
      if (scope.underHiddenGroup) errors.push("settings.navigation cannot be inside a hidden group or link");
    }

    const children = raw.children;
    if (children === undefined) return;
    if (!Array.isArray(children)) {
      errors.push(`${label} children must be an array`);
      return;
    }
    if (children.length > 0 && depth >= MAX_MAIN_DEPTH) {
      errors.push(`${label} exceeds the maximum menu depth of ${MAX_MAIN_DEPTH}`);
      return;
    }
    const childScope = { inGroup: false, underHiddenGroup: scope.underHiddenGroup || raw.hidden === true };
    children.forEach((child, index) => visit(child, depth + 1, `${position}.${index + 1}`, childScope));
  };

  const visitGroup = (raw: Record<string, unknown>, depth: number, position: string, scope: GroupScope) => {
    const label = `main group ${String(raw.id ?? position)}`;
    validateId(raw.id, label, ids, errors);
    if (typeof raw.label !== "string" || !raw.label.trim() || raw.label.trim().length > 80) {
      errors.push(`${label} needs a label under 80 characters`);
    }
    if (raw.target !== undefined) errors.push(`${label} cannot have a target`);
    for (const field of ["activePath", "matchExact", "shortcutId"]) {
      if (raw[field] !== undefined) errors.push(`${label} cannot have ${field}`);
    }
    validateOptionalText(raw, "description", 180, label, errors);
    validateOptionalBoolean(raw, "hidden", label, errors);
    validateAppearance(raw, label);
    if (scope.inGroup) {
      errors.push(`${label} cannot be inside another group`);
      return;
    }
    if (!Array.isArray(raw.children)) {
      errors.push(`${label} children must be an array`);
      return;
    }
    const memberScope = { inGroup: true, underHiddenGroup: scope.underHiddenGroup || raw.hidden === true };
    raw.children.forEach((child, index) => visit(child, depth, `${position}.${index + 1}`, memberScope));
  };

  const validateAppearance = (raw: Record<string, unknown>, label: string) => {
    if (raw.icon !== undefined && (typeof raw.icon !== "string" || !ICON_PATTERN.test(raw.icon))) {
      errors.push(`${label} has an invalid icon reference`);
    }
    if (raw.tone !== undefined && !isNavigationTone(raw.tone)) {
      errors.push(`${label} has an invalid tone`);
    }
  };

  value.items.forEach((entry, index) => visit(entry, 1, String(index + 1), { inGroup: false, underHiddenGroup: false }));
  if (count > MAX_MAIN_ITEMS) errors.push(`main cannot contain more than ${MAX_MAIN_ITEMS} items`);
  if (lockedNavigationCount !== 1) errors.push("main must contain exactly one settings.navigation item");
}

/** Fields every menu item shares: id, target, label, description, hidden. */
function validateItemBase(item: Record<string, unknown>, label: string, ids: Set<string>, errors: string[]) {
  validateId(item.id, label, ids, errors);
  validateTarget(item.target, label, errors);
  validateOptionalText(item, "label", 80, label, errors);
  validateOptionalText(item, "description", 180, label, errors);
  validateOptionalBoolean(item, "hidden", label, errors);
}

function validateOptionalBoolean(item: Record<string, unknown>, field: string, label: string, errors: string[]) {
  if (item[field] !== undefined && typeof item[field] !== "boolean") errors.push(`${label} ${field} must be boolean`);
}

function validateTarget(value: unknown, label: string, errors: string[]) {
  if (!parseNavigationTarget(value)) errors.push(`${label} has an invalid target`);
}

function validateCustomDestinations(value: unknown, errors: string[]): asserts value is NavCustomDestination[] {
  if (!Array.isArray(value)) {
    errors.push("customDestinations must be an array");
    return;
  }
  const ids = new Set<string>();
  value.forEach((custom, index) => {
    if (!isRecord(custom)) {
      errors.push(`custom destination ${index + 1} must be an object`);
      return;
    }
    const label = `custom destination ${String(custom.id ?? index + 1)}`;
    validateId(custom.id, `custom destination ${index + 1}`, ids, errors);
    if (custom.kind !== "INTERNAL" && custom.kind !== "EXTERNAL") {
      errors.push(`${label} has an invalid kind`);
    }
    if (typeof custom.label !== "string" || !custom.label.trim() || custom.label.trim().length > 80) {
      errors.push(`${label} needs a label under 80 characters`);
    }
    if (typeof custom.description !== "string" || custom.description.length > 180) {
      errors.push(`${label} description is too long`);
    }
    if (typeof custom.icon !== "string" || !ICON_PATTERN.test(custom.icon)) {
      errors.push(`${label} has an invalid icon reference`);
    }
    if (!isNavigationTone(custom.tone)) {
      errors.push(`${label} has an invalid tone`);
    }
    if (typeof custom.emoji !== "string" || !custom.emoji.trim()) {
      errors.push(`${label} needs an emoji`);
    }
    if (!isLauncherStyleKey(custom.launcherStyle)) {
      errors.push(`${label} has an invalid launcher style`);
    }
    if (custom.kind === "INTERNAL" && (typeof custom.path !== "string" || !isSafeInternalPath(custom.path))) {
      errors.push(`${label} needs an internal path beginning with /`);
    }
    if (custom.kind === "EXTERNAL" && (typeof custom.url !== "string" || !isSafeExternalUrl(custom.url))) {
      errors.push(`${label} needs an http or https URL`);
    }
  });
}

function validateCustomReference(item: unknown, customIds: Set<string>, errors: string[], prefix: string) {
  if (!isRecord(item) || !isRecord(item.target) || item.target.kind !== "CUSTOM") return;
  if (typeof item.target.customId === "string" && !customIds.has(item.target.customId)) {
    errors.push(`${prefix} ${String(item.id ?? "unknown")} references a missing custom destination`);
  }
}

function customIdSet(customDestinations: unknown): Set<string> {
  if (!Array.isArray(customDestinations)) return new Set();
  return new Set(
    customDestinations
      .filter(isRecord)
      .map((custom) => custom.id)
      .filter((id): id is string => typeof id === "string"),
  );
}

function validateOptionalText(
  value: Record<string, unknown>,
  field: string,
  maxLength: number,
  label: string,
  errors: string[],
) {
  const candidate = value[field];
  if (candidate !== undefined && typeof candidate !== "string") {
    errors.push(`${label} ${field} must be text`);
  } else if (typeof candidate === "string" && candidate.trim().length > maxLength) {
    errors.push(`${label} ${field} is too long`);
  }
}

function validateId(value: unknown, label: string, ids: Set<string>, errors: string[]) {
  if (typeof value !== "string" || !ID_PATTERN.test(value)) {
    errors.push(`${label} has an invalid id`);
    return;
  }
  if (ids.has(value)) errors.push(`${label} duplicates id ${value}`);
  ids.add(value);
}



function isSafeInternalPath(value: string): boolean {
  return value.startsWith("/") && !value.startsWith("//") && !value.includes("\\");
}

function isSafeExternalUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}
