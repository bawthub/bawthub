import { EMPTY_DRAFT, type FirstBotDraft } from "./FirstBotPanel";
import { COMPANION_STORAGE_KEY } from "./companion";
import { FIRST_JOB_STORAGE_KEY } from "./firstJob";
import { TEAM_ENDPOINTS_STORAGE_KEY, TEAM_PURPOSE_STORAGE_KEY, TEAM_SIZE_STORAGE_KEY } from "./TeamPanel";
import { PENDING_LINEUP_STORAGE_KEY } from "./presetLineup";
import { MAIN_STEPS, type MainStep } from "./wizardSteps";

export const STEP_STORAGE_KEY = "bawthub-setup-step";
export const DRAFT_STORAGE_KEY = "bawthub-setup-first-bot";
/** Legacy exposure/domains draft; only cleared now. */
const PREFERENCES_STORAGE_KEY = "bawthub-setup-preferences";
/** Slug of a first-bot attempt that failed after it may have saved the bot. */
export const PENDING_BOT_STORAGE_KEY = "bawthub-setup-pending-bot";
export const BOT_MODE_STORAGE_KEY = "bawthub-setup-bot-mode";

export function readStoredStep(): MainStep {
  const stored = window.localStorage.getItem(STEP_STORAGE_KEY);
  return MAIN_STEPS.find((name) => name === stored) ?? "connect";
}

export function readStoredDraft(): FirstBotDraft {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(DRAFT_STORAGE_KEY) ?? "null") as Partial<FirstBotDraft> | null;
    if (!parsed || typeof parsed !== "object") return EMPTY_DRAFT;
    return { ...EMPTY_DRAFT, ...parsed };
  } catch {
    return EMPTY_DRAFT;
  }
}

export function clearWizardStorage() {
  window.localStorage.removeItem(STEP_STORAGE_KEY);
  window.localStorage.removeItem(DRAFT_STORAGE_KEY);
  window.localStorage.removeItem(PREFERENCES_STORAGE_KEY);
  window.localStorage.removeItem(PENDING_BOT_STORAGE_KEY);
  window.localStorage.removeItem(PENDING_LINEUP_STORAGE_KEY);
  window.localStorage.removeItem(BOT_MODE_STORAGE_KEY);
  window.localStorage.removeItem(TEAM_PURPOSE_STORAGE_KEY);
  window.localStorage.removeItem(TEAM_SIZE_STORAGE_KEY);
  window.localStorage.removeItem(TEAM_ENDPOINTS_STORAGE_KEY);
  window.localStorage.removeItem(FIRST_JOB_STORAGE_KEY);
  window.localStorage.removeItem(COMPANION_STORAGE_KEY);
}
