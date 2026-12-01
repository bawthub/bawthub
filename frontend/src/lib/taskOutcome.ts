/**
 * TASK-1010: single BawtHub-side wording for the task `outcome` field, shared
 * by the server dispatch prompts and the client-built dispatch prompts.
 *
 * `outcome` = plain-language, user-facing statement of the behavior change a
 * task delivers. It is NOT the spec (`description`) and NOT the technical
 * receipt (`response`). Canonical agent-facing definition lives in
 * agent-skills `bawthub-mcp/references/tasks.md`.
 */
export const OUTCOME_FIELD_RULE =
  "`outcome` = 1-3 plain-language sentences a non-engineer understands: what now behaves differently for the user. No file names, code, or checklists.";

/** Appended to every "Finish → REVIEW" instruction. */
export const OUTCOME_FINISH_CLAUSE =
  `Also set \`outcome\` to what actually shipped (overwrite any planning draft). ${OUTCOME_FIELD_RULE}`;

/** Appended to spec-mode "→ REFINED" instructions. */
export const OUTCOME_SPEC_CLAUSE =
  `Also set \`outcome\` to the intended behavior change. ${OUTCOME_FIELD_RULE}`;
