-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateExtension
CREATE EXTENSION IF NOT EXISTS "vector";

-- CreateEnum
CREATE TYPE "TaskStatus" AS ENUM ('QUEUED', 'PLANNING', 'REFINED', 'IN_PROGRESS', 'REVIEW', 'COMPLETED', 'FAILED', 'BUG', 'CANCELLED', 'DELETED');

-- CreateEnum
CREATE TYPE "TaskPriority" AS ENUM ('URGENT', 'HIGH', 'MEDIUM', 'LOW', 'NONE');

-- CreateEnum
CREATE TYPE "TaskAssociationSource" AS ENUM ('DISPATCH', 'CHAT', 'AGENT', 'MANUAL', 'RECON');

-- CreateEnum
CREATE TYPE "StepStatus" AS ENUM ('PENDING', 'RUNNING', 'COMPLETED', 'FAILED', 'SKIPPED');

-- CreateEnum
CREATE TYPE "StepType" AS ENUM ('PLAN', 'READ_FILE', 'EDIT_FILE', 'CREATE_FILE', 'DELETE_FILE', 'RUN_COMMAND', 'SEARCH', 'ASK_USER', 'REVIEW');

-- CreateTable
CREATE TABLE "SlashCommand" (
    "id" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "template" TEXT NOT NULL,
    "promptShort" TEXT,
    "color" TEXT NOT NULL DEFAULT 'text-white/70',
    "icon" TEXT NOT NULL DEFAULT 'Sparkles',
    "args" JSONB,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SlashCommand_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UnraidContainer" (
    "id" TEXT NOT NULL,
    "containerId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "image" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'unraid',
    "webUiUrl" TEXT,
    "customUrl" TEXT,
    "iconUrl" TEXT,
    "customIconUrl" TEXT,
    "autoStart" BOOLEAN NOT NULL,
    "visible" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "groupId" TEXT,
    "ports" JSONB NOT NULL,
    "lanIpPorts" JSONB,
    "lastSyncedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UnraidContainer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UnraidContainerGroup" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UnraidContainerGroup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserPreference" (
    "entityId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserPreference_pkey" PRIMARY KEY ("entityId","key")
);

-- CreateTable
CREATE TABLE "NavigationAdmin" (
    "entityId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NavigationAdmin_pkey" PRIMARY KEY ("entityId")
);

-- CreateTable
CREATE TABLE "NavConfig" (
    "menuKey" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "seenKeys" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NavConfig_pkey" PRIMARY KEY ("menuKey")
);

-- CreateTable
CREATE TABLE "NavCustomDestination" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "path" TEXT,
    "url" TEXT,
    "icon" TEXT NOT NULL DEFAULT 'lucide:ExternalLink',
    "emoji" TEXT NOT NULL DEFAULT '🔗',
    "tone" TEXT NOT NULL DEFAULT 'cyan',
    "launcherStyle" TEXT NOT NULL DEFAULT 'slate',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NavCustomDestination_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NavMenuItem" (
    "id" TEXT NOT NULL,
    "menuKey" TEXT NOT NULL,
    "parentId" TEXT,
    "kind" TEXT NOT NULL,
    "destinationKey" TEXT,
    "customId" TEXT,
    "params" JSONB,
    "label" TEXT,
    "description" TEXT,
    "icon" TEXT,
    "emoji" TEXT,
    "tone" TEXT,
    "launcherStyle" TEXT,
    "activePath" TEXT,
    "matchExact" BOOLEAN NOT NULL DEFAULT false,
    "layout" JSONB,
    "wide" BOOLEAN NOT NULL DEFAULT false,
    "hidden" BOOLEAN NOT NULL DEFAULT false,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NavMenuItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NavConfigRevision" (
    "id" TEXT NOT NULL,
    "menuKey" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "authorId" TEXT NOT NULL,
    "snapshot" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NavConfigRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NavShortcut" (
    "id" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "chord" TEXT NOT NULL,
    "action" TEXT NOT NULL DEFAULT 'NAVIGATE',
    "destinationKey" TEXT,
    "customId" TEXT,
    "params" JSONB,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NavShortcut_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TtsSetting" (
    "provider" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TtsSetting_pkey" PRIMARY KEY ("provider","key")
);

-- CreateTable
CREATE TABLE "TtsVoice" (
    "provider" TEXT NOT NULL,
    "voiceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "config" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TtsVoice_pkey" PRIMARY KEY ("provider","voiceId")
);

-- CreateTable
CREATE TABLE "BotColorMapping" (
    "richName" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "hex" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BotColorMapping_pkey" PRIMARY KEY ("richName")
);

-- CreateTable
CREATE TABLE "AvatarSettings" (
    "id" TEXT NOT NULL,
    "modelPath" TEXT NOT NULL,
    "meshVisibility" JSONB NOT NULL,
    "morphOverrides" JSONB NOT NULL,
    "materialOverrides" JSONB,
    "armSpaceOffset" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "activePresetId" TEXT,
    "sceneSettings" JSONB,
    "linkedBotSlug" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AvatarSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AvatarSettingsPreset" (
    "id" TEXT NOT NULL,
    "modelPath" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "meshVisibility" JSONB NOT NULL,
    "morphOverrides" JSONB NOT NULL,
    "materialOverrides" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AvatarSettingsPreset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BoneMapping" (
    "id" TEXT NOT NULL,
    "modelPath" TEXT NOT NULL,
    "rigType" TEXT NOT NULL DEFAULT 'unknown',
    "mapping" JSONB NOT NULL,
    "allBoneNames" JSONB,
    "morphTargets" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BoneMapping_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AvatarAnimation" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AvatarAnimation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BotReplyNotification" (
    "id" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "botId" TEXT NOT NULL,
    "turnId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "readAt" TIMESTAMP(3),

    CONSTRAINT "BotReplyNotification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentProject" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "contextPrompt" TEXT NOT NULL DEFAULT '',
    "color" TEXT NOT NULL DEFAULT '#3b82f6',
    "icon" TEXT NOT NULL DEFAULT 'layers',
    "agentBotId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AgentProject_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentTask" (
    "id" TEXT NOT NULL,
    "shortId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "outcome" TEXT,
    "imageUrls" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" "TaskStatus" NOT NULL DEFAULT 'QUEUED',
    "priority" "TaskPriority" NOT NULL DEFAULT 'MEDIUM',
    "response" TEXT,
    "modelId" TEXT,
    "planned" BOOLEAN NOT NULL DEFAULT false,
    "projectId" TEXT,
    "agentBotId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "embedding" vector(384),
    "responseEmbedding" vector(384),
    "embeddingTextHash" TEXT,
    "embeddingUpdatedAt" TIMESTAMPTZ(6),

    CONSTRAINT "AgentTask_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "KeepImportSource" (
    "id" TEXT NOT NULL,
    "account" TEXT NOT NULL,
    "noteName" TEXT NOT NULL,
    "noteTitle" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "KeepImportSource_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "KeepTaskImport" (
    "id" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "textHash" TEXT NOT NULL,
    "content" TEXT,
    "taskId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "KeepTaskImport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentInitiativeState" (
    "taskId" TEXT NOT NULL,
    "mandateVersion" TEXT NOT NULL,
    "objective" TEXT NOT NULL,
    "acceptanceCriteria" TEXT NOT NULL,
    "currentTaskRef" TEXT NOT NULL,
    "nextAction" TEXT NOT NULL,
    "completedEvidence" JSONB NOT NULL DEFAULT '[]',
    "blockers" JSONB NOT NULL DEFAULT '[]',
    "operationIds" JSONB NOT NULL DEFAULT '[]',
    "pendingCallbacks" JSONB NOT NULL DEFAULT '[]',
    "unresolvedUncertainty" TEXT,
    "generation" INTEGER NOT NULL DEFAULT 0,
    "leaseOwner" TEXT,
    "leaseTokenHash" TEXT,
    "leaseExpiresAt" TIMESTAMP(3),
    "runId" TEXT,
    "runSessionId" TEXT,
    "runTurnId" TEXT,
    "runTriggerMessageId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentInitiativeState_pkey" PRIMARY KEY ("taskId")
);

-- CreateTable
CREATE TABLE "AgentInitiativeEvent" (
    "id" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "generation" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "operationKey" TEXT,
    "operationId" TEXT,
    "outcome" TEXT,
    "detail" JSONB,
    "sessionId" TEXT,
    "turnId" TEXT,
    "triggerMessageId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentInitiativeEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentConversationIdentity" (
    "sessionId" TEXT NOT NULL,
    "botId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "firstLinkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentConversationIdentity_pkey" PRIMARY KEY ("sessionId")
);

-- CreateTable
CREATE TABLE "AgentTaskSession" (
    "id" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "botId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "source" "TaskAssociationSource" NOT NULL,
    "linkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentTaskSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentTaskTurn" (
    "id" TEXT NOT NULL,
    "taskSessionId" TEXT NOT NULL,
    "triggerMessageId" TEXT NOT NULL,
    "turnId" TEXT,
    "source" "TaskAssociationSource" NOT NULL,
    "linkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentTaskTurn_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentStep" (
    "id" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "orderIndex" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "status" "StepStatus" NOT NULL DEFAULT 'PENDING',
    "type" "StepType" NOT NULL DEFAULT 'PLAN',
    "output" TEXT,
    "filePath" TEXT,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AgentStep_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Upload" (
    "id" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "width" INTEGER,
    "height" INTEGER,
    "taskId" TEXT,
    "projectId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Upload_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentActivity" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "actorType" TEXT NOT NULL,
    "actorId" TEXT,
    "taskId" TEXT,
    "projectId" TEXT,
    "meta" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentActivity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TrackedRepo" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TrackedRepo_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "_TaskDependencies" (
    "A" TEXT NOT NULL,
    "B" TEXT NOT NULL,

    CONSTRAINT "_TaskDependencies_AB_pkey" PRIMARY KEY ("A","B")
);

-- CreateIndex
CREATE UNIQUE INDEX "SlashCommand_trigger_key" ON "SlashCommand"("trigger");

-- CreateIndex
CREATE INDEX "SlashCommand_sortOrder_idx" ON "SlashCommand"("sortOrder");

-- CreateIndex
CREATE UNIQUE INDEX "UnraidContainer_containerId_key" ON "UnraidContainer"("containerId");

-- CreateIndex
CREATE INDEX "NavMenuItem_menuKey_parentId_sortOrder_idx" ON "NavMenuItem"("menuKey", "parentId", "sortOrder");

-- CreateIndex
CREATE INDEX "NavMenuItem_customId_idx" ON "NavMenuItem"("customId");

-- CreateIndex
CREATE INDEX "NavConfigRevision_menuKey_createdAt_idx" ON "NavConfigRevision"("menuKey", "createdAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "NavConfigRevision_menuKey_version_key" ON "NavConfigRevision"("menuKey", "version");

-- CreateIndex
CREATE INDEX "NavShortcut_entityId_enabled_idx" ON "NavShortcut"("entityId", "enabled");

-- CreateIndex
CREATE UNIQUE INDEX "NavShortcut_entityId_chord_key" ON "NavShortcut"("entityId", "chord");

-- CreateIndex
CREATE UNIQUE INDEX "AvatarSettings_modelPath_key" ON "AvatarSettings"("modelPath");

-- CreateIndex
CREATE UNIQUE INDEX "AvatarSettingsPreset_modelPath_name_key" ON "AvatarSettingsPreset"("modelPath", "name");

-- CreateIndex
CREATE UNIQUE INDEX "BoneMapping_modelPath_key" ON "BoneMapping"("modelPath");

-- CreateIndex
CREATE UNIQUE INDEX "AvatarAnimation_name_key" ON "AvatarAnimation"("name");

-- CreateIndex
CREATE INDEX "AvatarAnimation_enabled_sortOrder_idx" ON "AvatarAnimation"("enabled", "sortOrder");

-- CreateIndex
CREATE INDEX "BotReplyNotification_entityId_createdAt_idx" ON "BotReplyNotification"("entityId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "BotReplyNotification_entityId_readAt_idx" ON "BotReplyNotification"("entityId", "readAt");

-- CreateIndex
CREATE UNIQUE INDEX "BotReplyNotification_entityId_turnId_key" ON "BotReplyNotification"("entityId", "turnId");

-- CreateIndex
CREATE UNIQUE INDEX "AgentProject_name_key" ON "AgentProject"("name");

-- CreateIndex
CREATE UNIQUE INDEX "AgentTask_shortId_key" ON "AgentTask"("shortId");

-- CreateIndex
CREATE INDEX "AgentTask_projectId_position_idx" ON "AgentTask"("projectId", "position");

-- CreateIndex
CREATE INDEX "AgentTask_status_idx" ON "AgentTask"("status");

-- CreateIndex
CREATE UNIQUE INDEX "KeepImportSource_account_key" ON "KeepImportSource"("account");

-- CreateIndex
CREATE UNIQUE INDEX "KeepTaskImport_taskId_key" ON "KeepTaskImport"("taskId");

-- CreateIndex
CREATE INDEX "KeepTaskImport_taskId_idx" ON "KeepTaskImport"("taskId");

-- CreateIndex
CREATE UNIQUE INDEX "KeepTaskImport_sourceId_textHash_key" ON "KeepTaskImport"("sourceId", "textHash");

-- CreateIndex
CREATE INDEX "AgentInitiativeState_leaseExpiresAt_idx" ON "AgentInitiativeState"("leaseExpiresAt");

-- CreateIndex
CREATE INDEX "AgentInitiativeState_runId_idx" ON "AgentInitiativeState"("runId");

-- CreateIndex
CREATE INDEX "AgentInitiativeEvent_taskId_createdAt_idx" ON "AgentInitiativeEvent"("taskId", "createdAt");

-- CreateIndex
CREATE INDEX "AgentInitiativeEvent_operationId_idx" ON "AgentInitiativeEvent"("operationId");

-- CreateIndex
CREATE UNIQUE INDEX "AgentInitiativeEvent_taskId_runId_kind_operationKey_key" ON "AgentInitiativeEvent"("taskId", "runId", "kind", "operationKey");

-- CreateIndex
CREATE INDEX "AgentConversationIdentity_botId_userId_idx" ON "AgentConversationIdentity"("botId", "userId");

-- CreateIndex
CREATE INDEX "AgentTaskSession_taskId_lastUsedAt_idx" ON "AgentTaskSession"("taskId", "lastUsedAt");

-- CreateIndex
CREATE INDEX "AgentTaskSession_sessionId_idx" ON "AgentTaskSession"("sessionId");

-- CreateIndex
CREATE UNIQUE INDEX "AgentTaskSession_taskId_sessionId_key" ON "AgentTaskSession"("taskId", "sessionId");

-- CreateIndex
CREATE INDEX "AgentTaskTurn_triggerMessageId_idx" ON "AgentTaskTurn"("triggerMessageId");

-- CreateIndex
CREATE INDEX "AgentTaskTurn_turnId_idx" ON "AgentTaskTurn"("turnId");

-- CreateIndex
CREATE UNIQUE INDEX "AgentTaskTurn_taskSessionId_triggerMessageId_key" ON "AgentTaskTurn"("taskSessionId", "triggerMessageId");

-- CreateIndex
CREATE INDEX "AgentStep_taskId_idx" ON "AgentStep"("taskId");

-- CreateIndex
CREATE UNIQUE INDEX "Upload_sha256_key" ON "Upload"("sha256");

-- CreateIndex
CREATE INDEX "Upload_taskId_idx" ON "Upload"("taskId");

-- CreateIndex
CREATE INDEX "Upload_projectId_idx" ON "Upload"("projectId");

-- CreateIndex
CREATE INDEX "AgentActivity_createdAt_idx" ON "AgentActivity"("createdAt");

-- CreateIndex
CREATE INDEX "AgentActivity_taskId_idx" ON "AgentActivity"("taskId");

-- CreateIndex
CREATE INDEX "AgentActivity_actorId_idx" ON "AgentActivity"("actorId");

-- CreateIndex
CREATE INDEX "AgentActivity_projectId_idx" ON "AgentActivity"("projectId");

-- CreateIndex
CREATE INDEX "AgentActivity_type_idx" ON "AgentActivity"("type");

-- CreateIndex
CREATE UNIQUE INDEX "TrackedRepo_path_key" ON "TrackedRepo"("path");

-- CreateIndex
CREATE INDEX "_TaskDependencies_B_index" ON "_TaskDependencies"("B");

-- AddForeignKey
ALTER TABLE "UnraidContainer" ADD CONSTRAINT "UnraidContainer_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "UnraidContainerGroup"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NavMenuItem" ADD CONSTRAINT "NavMenuItem_menuKey_fkey" FOREIGN KEY ("menuKey") REFERENCES "NavConfig"("menuKey") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NavMenuItem" ADD CONSTRAINT "NavMenuItem_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "NavMenuItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NavMenuItem" ADD CONSTRAINT "NavMenuItem_customId_fkey" FOREIGN KEY ("customId") REFERENCES "NavCustomDestination"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NavConfigRevision" ADD CONSTRAINT "NavConfigRevision_menuKey_fkey" FOREIGN KEY ("menuKey") REFERENCES "NavConfig"("menuKey") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentTask" ADD CONSTRAINT "AgentTask_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "AgentProject"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KeepTaskImport" ADD CONSTRAINT "KeepTaskImport_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "KeepImportSource"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KeepTaskImport" ADD CONSTRAINT "KeepTaskImport_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "AgentTask"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentInitiativeState" ADD CONSTRAINT "AgentInitiativeState_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "AgentTask"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentInitiativeEvent" ADD CONSTRAINT "AgentInitiativeEvent_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "AgentTask"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentTaskSession" ADD CONSTRAINT "AgentTaskSession_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "AgentTask"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentTaskSession" ADD CONSTRAINT "AgentTaskSession_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AgentConversationIdentity"("sessionId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentTaskTurn" ADD CONSTRAINT "AgentTaskTurn_taskSessionId_fkey" FOREIGN KEY ("taskSessionId") REFERENCES "AgentTaskSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentStep" ADD CONSTRAINT "AgentStep_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "AgentTask"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Upload" ADD CONSTRAINT "Upload_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "AgentTask"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Upload" ADD CONSTRAINT "Upload_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "AgentProject"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentActivity" ADD CONSTRAINT "AgentActivity_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "AgentTask"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentActivity" ADD CONSTRAINT "AgentActivity_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "AgentProject"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_TaskDependencies" ADD CONSTRAINT "_TaskDependencies_A_fkey" FOREIGN KEY ("A") REFERENCES "AgentTask"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_TaskDependencies" ADD CONSTRAINT "_TaskDependencies_B_fkey" FOREIGN KEY ("B") REFERENCES "AgentTask"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Invariants Prisma cannot represent: cosine vector search and one primary
-- conversation per task. Keep these in the committed baseline for new tenants.
CREATE INDEX "AgentTask_embedding_hnsw"
  ON "AgentTask" USING hnsw ("embedding" vector_cosine_ops);
CREATE INDEX "AgentTask_responseEmbedding_hnsw"
  ON "AgentTask" USING hnsw ("responseEmbedding" vector_cosine_ops);
CREATE UNIQUE INDEX "AgentTaskSession_one_primary_per_task"
  ON "AgentTaskSession" ("taskId") WHERE "isPrimary" = true;
