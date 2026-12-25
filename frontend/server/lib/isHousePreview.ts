/**
 * True in the frontend a house runs from a task worktree. Its database login
 * is limited (TASK-4024), so filling tables with defaults and starting
 * installation-wide jobs is left to the main site.
 */
export function isHousePreview(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.BAWT_HOUSE_PREVIEW === "on";
}
