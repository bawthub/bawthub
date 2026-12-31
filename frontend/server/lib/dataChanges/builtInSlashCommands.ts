import type { DataChange } from "./applyOnce";

export const BUILT_IN_SLASH_COMMANDS_CHANGE = "built-in-slash-commands";

/** What every install's saved list started with. */
const STARTING_SET = ["tail", "recap", "forward", "new-chat"];

/** Later additions, each only where its own change ran: the change's name and the action. */
const ADDED_LATER = [
  { change: "limits-slash-command", actionId: "limits" },
  { change: "private-slash-command", actionId: "private-chat" },
];

/**
 * Built-in slash commands moved from saved rows into code (TASK-4896). A list
 * that has rows already holds this install's copy of what it started with, or
 * shows that it was deleted, so those built-ins are recorded as replaced and
 * the saved list stays exactly as it was. An empty list shows no removal:
 * every built-in appears.
 */
export const moveBuiltInSlashCommands: DataChange = async (tx) => {
  if ((await tx.slashCommand.count()) === 0) return;
  const ran = await tx.dataChange.findMany({ where: { name: { in: ADDED_LATER.map((item) => item.change) } }, select: { name: true } });
  const later = ADDED_LATER.filter((item) => ran.some((row) => row.name === item.change)).map((item) => item.actionId);
  await tx.removedSlashCommand.createMany({
    data: [...STARTING_SET, ...later].map((actionId) => ({ actionId })),
    skipDuplicates: true,
  });
  // The starting /new sent "/new" as a prompt; it now runs the action, under whatever name it has.
  await tx.slashCommand.updateMany({ where: { template: "/new", actionId: null }, data: { template: "", actionId: "new-chat" } });
};
