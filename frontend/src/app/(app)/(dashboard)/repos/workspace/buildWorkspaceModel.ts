import { orderRepoFiles } from "../fileOrdering";
import { provenBotIds } from "./botOwnership";
import {
  repoFileIdentityKey,
  type WorkspaceFile,
  type WorkspaceFileAttribution,
  type WorkspaceGroup,
  type WorkspaceLens,
  type WorkspaceModel,
  type WorkspaceProjection,
  type WorkspaceProvenanceResponse,
  type WorkspaceStatusResponse,
} from "@/lib/repoWorkspace";

function orderedKeys(files: WorkspaceFile[]): string[] {
  return orderRepoFiles(files).map(repoFileIdentityKey);
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** "Not matched yet" is not "nobody made it" (TASK-3722). */
const UNCHECKED = { title: "Owner not checked", subtitle: "Turn records have not been matched to these changes yet" };

/**
 * Bot lens: one group per bot with every file its turns touched (a file two
 * bots touched appears under both, like shared files under turns). Files
 * whose proven changes span bots also land in "Shared between bots". Files no
 * bot can claim stay visible under Unattributed / Unknown bot — the lens
 * never drops dirty scope.
 */
function buildBotGroups(
  files: WorkspaceFile[],
  attributionByKey: Record<string, WorkspaceFileAttribution>,
  provenance: WorkspaceProvenanceResponse | undefined,
  unattributedKeys: string[],
  uncheckedKeys: string[],
  filesByKey: Record<string, WorkspaceFile>,
): WorkspaceGroup[] {
  const botMap = new Map<string, WorkspaceGroup & { turnIds: string[]; taskShortIds: string[] }>();
  const crossBotKeys: string[] = [];
  const unknownBotKeys: string[] = [];
  const unattributed = new Set(unattributedKeys);
  for (const file of files) {
    const key = repoFileIdentityKey(file);
    const evidence = attributionByKey[key];
    const candidates = evidence?.candidates ?? [];
    if (provenBotIds(evidence).length > 1) crossBotKeys.push(key);
    if (evidence && !unattributed.has(key) && !candidates.some((candidate) => candidate.botId)) unknownBotKeys.push(key);
    for (const candidate of candidates) {
      if (!candidate.botId) continue;
      const group = botMap.get(candidate.botId) ?? {
        id: `bot:${candidate.botId}`,
        kind: "bot" as const,
        title: candidate.botId,
        fileKeys: [],
        repoIds: [],
        turnIds: [],
        taskShortIds: [],
        botIds: [candidate.botId],
        createdAt: candidate.createdAt,
      };
      group.fileKeys = unique([...group.fileKeys, key]);
      group.repoIds = unique([...group.repoIds, file.repoId]);
      group.turnIds = unique([...group.turnIds, candidate.turnId]);
      const association = candidate.taskAssociation;
      const taskIds = association.status === "unique" ? [association.task.id]
        : association.status === "ambiguous" ? association.tasks.map((task) => task.id)
          : [];
      group.taskShortIds = unique([
        ...group.taskShortIds,
        ...taskIds.map((id) => provenance?.tasks[id]?.shortId ?? id),
      ]);
      if (candidate.createdAt > (group.createdAt ?? "")) group.createdAt = candidate.createdAt;
      botMap.set(candidate.botId, group);
    }
  }
  // Alphabetical, not recency: live refreshes shouldn't reshuffle the rail
  // every time a bot lands another turn.
  const groups: WorkspaceGroup[] = [...botMap.values()]
    .sort((a, b) => a.title.localeCompare(b.title))
    .map(({ taskShortIds, ...group }) => {
      const tasks = [...taskShortIds].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
      const taskLabel = tasks.length === 0 ? null
        : tasks.length <= 3 ? tasks.join(", ")
          : `${tasks.slice(0, 3).join(", ")} +${tasks.length - 3}`;
      return {
        ...group,
        fileKeys: orderedKeys(group.fileKeys.map((key) => filesByKey[key])),
        subtitle: [plural(group.turnIds.length, "turn"), taskLabel].filter(Boolean).join(" · "),
      };
    });
  const trailing: Array<[string, WorkspaceGroup["kind"], string, string, string[]]> = [
    ["bot-shared", "shared", "Shared between bots", "Changes from more than one bot in the same file", crossBotKeys],
    ["bot-unknown", "unattributed", "Unknown bot", "Matched turns without a recorded bot", unknownBotKeys],
    ["bot-unattributed", "unattributed", "No owner found", "No recorded turn matches these changes", unattributedKeys],
    ["bot-unchecked", "unchecked", UNCHECKED.title, UNCHECKED.subtitle, uncheckedKeys],
  ];
  for (const [id, kind, title, subtitle, keys] of trailing) {
    if (!keys.length) continue;
    groups.push({
      id,
      kind,
      title,
      subtitle,
      fileKeys: unique(keys),
      repoIds: unique(keys.map((key) => filesByKey[key].repoId)),
    });
  }
  return groups;
}

export function buildWorkspaceModel(
  status: WorkspaceStatusResponse | undefined,
  provenance: WorkspaceProvenanceResponse | undefined,
): WorkspaceModel {
  const files = status?.repos.flatMap((repo) => repo.files) ?? [];
  const filesByKey = Object.fromEntries(files.map((file) => [repoFileIdentityKey(file), file]));
  const validKeys = new Set(Object.keys(filesByKey));
  const attributionReady = Boolean(provenance && provenance.statusFingerprint === status?.fingerprint);
  const attribution = attributionReady ? provenance?.files ?? [] : [];
  const attributionByKey = Object.fromEntries(
    attribution
      .map((item) => [repoFileIdentityKey(item), item] as const)
      .filter(([key]) => validKeys.has(key)),
  ) as Record<string, WorkspaceFileAttribution>;

  const repoGroups: WorkspaceGroup[] = (status?.repos ?? []).map((repo) => ({
    id: `repo:${repo.repo.id}`,
    kind: "repository",
    title: repo.repo.name,
    subtitle: repo.branch || undefined,
    fileKeys: orderedKeys(repo.files),
    repoIds: [repo.repo.id],
  }));

  const turnMap = new Map<string, WorkspaceGroup>();
  const noTaskKeys: string[] = [];
  const sharedKeys: string[] = [];
  const unattributedKeys: string[] = [];
  const uncheckedKeys: string[] = [];
  for (const file of files) {
    const key = repoFileIdentityKey(file);
    const evidence = attributionByKey[key];
    if (attributionReady && !evidence) uncheckedKeys.push(key);
    if (evidence?.ownership === "unattributed") unattributedKeys.push(key);
    if (evidence?.ownership === "shared") sharedKeys.push(key);
    for (const candidate of evidence?.candidates ?? []) {
      const group = turnMap.get(candidate.turnId) ?? {
        id: `turn:${candidate.turnId}`,
        kind: "turn",
        title: candidate.prompt?.trim() || `Turn ${candidate.turnId.slice(0, 8)}`,
        subtitle: candidate.botId ?? undefined,
        fileKeys: [],
        repoIds: [],
        turnIds: [candidate.turnId],
        botIds: candidate.botId ? [candidate.botId] : [],
        sessionId: candidate.sessionId ?? null,
        createdAt: candidate.createdAt,
      } satisfies WorkspaceGroup;
      group.fileKeys.push(key);
      group.repoIds.push(file.repoId);
      group.fileKeys = unique(group.fileKeys);
      group.repoIds = unique(group.repoIds);
      turnMap.set(candidate.turnId, group);
      if (candidate.taskAssociation.status === "unassociated") noTaskKeys.push(key);
    }
  }
  const turnGroups = [...turnMap.values()].sort((a, b) =>
    (b.createdAt ?? "").localeCompare(a.createdAt ?? "")
  );
  if (sharedKeys.length) {
    turnGroups.push({
      id: "shared",
      kind: "shared",
      title: "Shared changes",
      subtitle: "Touched by multiple turns or only partially explained",
      fileKeys: unique(sharedKeys),
      repoIds: unique(sharedKeys.map((key) => filesByKey[key].repoId)),
    });
  }
  if (unattributedKeys.length) {
    turnGroups.push({
      id: "unattributed",
      kind: "unattributed",
      title: "No owner found",
      subtitle: "No recorded turn matches these changes",
      fileKeys: unique(unattributedKeys),
      repoIds: unique(unattributedKeys.map((key) => filesByKey[key].repoId)),
    });
  }

  const unchecked: WorkspaceGroup[] = uncheckedKeys.length ? [{
    id: "unchecked",
    kind: "unchecked",
    ...UNCHECKED,
    fileKeys: unique(uncheckedKeys),
    repoIds: unique(uncheckedKeys.map((key) => filesByKey[key].repoId)),
  }] : [];
  turnGroups.push(...unchecked);

  const botGroups = buildBotGroups(files, attributionByKey, provenance, unattributedKeys, uncheckedKeys, filesByKey);

  const taskMap = new Map<string, WorkspaceGroup>();
  const ambiguousMap = new Map<string, WorkspaceGroup>();
  for (const file of files) {
    const key = repoFileIdentityKey(file);
    const evidence = attributionByKey[key];
    for (const candidate of evidence?.candidates ?? []) {
      const association = candidate.taskAssociation;
      const tasks = association.status === "unique" ? [association.task]
        : association.status === "ambiguous" ? association.tasks
          : [];
      for (const task of tasks) {
        const source = association.status === "ambiguous" ? ambiguousMap : taskMap;
        const model = provenance?.tasks[task.id];
        const group = source.get(task.id) ?? {
          id: `${association.status === "ambiguous" ? "ambiguous-task" : "task"}:${task.id}`,
          kind: "task",
          title: model ? `${model.shortId} · ${model.title}` : task.shortId,
          subtitle: association.status === "ambiguous" ? "Ambiguous task association" : model?.status,
          fileKeys: [],
          repoIds: [],
          turnIds: [],
          taskIds: [task.id],
          botIds: [],
        } satisfies WorkspaceGroup;
        group.fileKeys = unique([...group.fileKeys, key]);
        group.repoIds = unique([...group.repoIds, file.repoId]);
        group.turnIds = unique([...(group.turnIds ?? []), candidate.turnId]);
        if (candidate.botId) group.botIds = unique([...(group.botIds ?? []), candidate.botId]);
        source.set(task.id, group);
      }
    }
  }
  const taskGroups = [...taskMap.values(), ...ambiguousMap.values()].sort((a, b) =>
    a.title.localeCompare(b.title, undefined, { numeric: true })
  );
  if (noTaskKeys.length) {
    taskGroups.push({
      id: "no-task",
      kind: "no-task",
      title: "No task",
      subtitle: "Attributed turns without a durable task link",
      fileKeys: unique(noTaskKeys),
      repoIds: unique(noTaskKeys.map((key) => filesByKey[key].repoId)),
    });
  }
  if (unattributedKeys.length) {
    taskGroups.push({
      id: "task-unattributed",
      kind: "unattributed",
      title: "No owner found",
      subtitle: "No recorded turn matches these changes",
      fileKeys: unique(unattributedKeys),
      repoIds: unique(unattributedKeys.map((key) => filesByKey[key].repoId)),
    });
  }

  taskGroups.push(...unchecked);

  const statusDefinitions = [
    ["staged", "Staged", (file: WorkspaceFile) => file.staged],
    ["changes", "Changes", (file: WorkspaceFile) => !file.staged && file.status !== "?"],
    ["untracked", "Untracked", (file: WorkspaceFile) => file.status === "?"],
  ] as const;
  const statusGroups = statusDefinitions.map(([id, title, predicate]) => {
    const matching = files.filter(predicate);
    return {
      id: `status:${id}`,
      kind: "status" as const,
      title,
      fileKeys: orderedKeys(matching),
      repoIds: unique(matching.map((file) => file.repoId)),
    };
  }).filter((group) => group.fileKeys.length > 0);

  return {
    filesByKey,
    attributionByKey,
    repoGroups,
    botGroups,
    turnGroups,
    taskGroups,
    statusGroups,
    allFileKeys: repoGroups.flatMap((group) => group.fileKeys),
    warnings: unique([...(status?.warnings ?? []), ...(provenance?.warnings ?? [])]),
    staleProvenance: Boolean(provenance && provenance.statusFingerprint !== status?.fingerprint),
  };
}

export function projectWorkspace(
  model: WorkspaceModel,
  lens: WorkspaceLens,
  context: { repoId?: string | null; botId?: string | null; turnId?: string | null; taskId?: string | null; showClean?: boolean },
): WorkspaceProjection {
  // Clean worktrees (a successful status read with no files) clutter the
  // changes list, so the repository views hide them unless asked (TASK-2328).
  // A failed read is a warning, never an empty group, so nothing unknown hides.
  // A repository the user explicitly picked still shows, clean or not.
  const hideClean = (lens === "all" || (lens === "repo" && !context.repoId)) && !context.showClean;
  const repoGroups = hideClean ? model.repoGroups.filter((group) => group.fileKeys.length > 0) : model.repoGroups;
  const hiddenCleanCount = model.repoGroups.length - repoGroups.length;
  let groups = lens === "all" ? repoGroups
    : lens === "repo" ? repoGroups.filter((group) => !context.repoId || group.repoIds.includes(context.repoId))
      : lens === "bot" ? model.botGroups.filter((group) => !context.botId || group.botIds?.includes(context.botId))
        : lens === "turn" ? model.turnGroups.filter((group) => !context.turnId || group.turnIds?.includes(context.turnId))
          : lens === "task" ? model.taskGroups.filter((group) => !context.taskId || group.taskIds?.includes(context.taskId))
            : model.statusGroups;
  if (groups.length === 0 && lens !== "all") {
    groups = lens === "repo" ? model.repoGroups.slice(0, 1)
      : lens === "bot" ? model.botGroups
        : lens === "turn" ? model.turnGroups
          : lens === "task" ? model.taskGroups
            : model.statusGroups;
  }
  return {
    lens,
    groups,
    visibleFileKeys: unique(groups.flatMap((group) => group.fileKeys)),
    hiddenCleanCount,
  };
}
