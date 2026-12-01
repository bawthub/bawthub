/**
 * Seed script for the Agent Task System.
 *
 * Seeds the system with its own implementation as the first project,
 * and the implementation steps as tasks with real statuses.
 *
 * Usage:
 *   cd frontend && npx tsx prisma/seed-agents.ts
 */

import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { nodePgConnectionString } from "../src/lib/nodePgUrl.mjs";
import { TaskUpdateHandler } from "../server/lib/taskWrites/handler";

// Task rows are written through the task write handler, audited as the seed.
const SEED_ACTOR = { actorType: "system", actorId: "seed" } as const;

function resolveDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL?.trim();
  if (raw) return raw;
  const user = process.env.POSTGRES_USER;
  const password = process.env.POSTGRES_PASSWORD;
  if (!user || !password) {
    throw new Error("DATABASE_URL or POSTGRES_USER/POSTGRES_PASSWORD required");
  }
  const host = process.env.POSTGRES_HOST || "127.0.0.1";
  const db = process.env.POSTGRES_DB || "echo";
  return `postgresql://${user}:${encodeURIComponent(password)}@${host}:5432/${db}?schema=public`;
}

const adapter = new PrismaPg({ connectionString: nodePgConnectionString(resolveDatabaseUrl()) });
const prisma = new PrismaClient({ adapter });

const CONTEXT_PROMPT = `Building a new top-level "Agents" section in the bawthub frontend.
Vite 8 + Hono + React Router v8 + React 19 + Tailwind 4 + Prisma. Dark glass theme with blue/cyan accents.

Projects carry contextPrompt (what the project is, its stack, conventions, key files).

Tasks have steps with status tracking. API is flat REST at /api/agents/*.
Data lives in Prisma (PostgreSQL).

UI reuses ToolsPageShell, DataPanel, PageHeader, StatusBadge from tools/_components/.
Sub-nav mirrors ToolsSubNav pattern with two pages: Tasks and Projects.
Tone: blue. Icon: Bot (Lucide) / Robot (Phosphor).

Key directories:
- frontend/prisma/schema.prisma — data models
- frontend/src/app/api/agents/ — REST API routes
- frontend/src/app/agents/ — AgentsSubNav, API client
- frontend/src/app/(app)/agents/ — layout, pages, components
- frontend/src/app/(app)/agents/_components/ — shared UI components
- frontend/src/app/(app)/agents/tasks/ — tasks page
- frontend/src/app/(app)/agents/projects/ — projects page

Agent-friendly API design:
- GET /api/agents/projects/[id]/context — plain text context for agents
- POST /api/agents/tasks/generate-plan — LLM-assisted plan generation (preview, not auto-save)
- POST /api/agents/tasks/[id]/promote — promote task to project when scope grows`;

// Tasks representing the implementation plan itself.
// Status reflects actual state after implementation.
const TASKS = [
  {
    shortId: "TASK-1",
    title: "Prisma schema — 3 models + migration",
    description: "Add AgentProject, AgentTask, AgentStep models with enums to schema.prisma and run migration",
    status: "COMPLETED" as const,
    priority: "HIGH" as const,
    steps: [
      { title: "Define TaskStatus, TaskPriority, StepStatus, StepType enums", type: "EDIT_FILE" as const, status: "COMPLETED" as const },
      { title: "Add AgentProject model with contextPrompt field", type: "EDIT_FILE" as const, status: "COMPLETED" as const },
      { title: "Add AgentTask model with relations and indexes", type: "EDIT_FILE" as const, status: "COMPLETED" as const },
      { title: "Add AgentStep model with cascade delete", type: "EDIT_FILE" as const, status: "COMPLETED" as const },
      { title: "Run prisma generate", type: "RUN_COMMAND" as const, status: "COMPLETED" as const },
    ],
  },
  {
    shortId: "TASK-2",
    title: "API routes — projects, tasks, steps, plan generation",
    description: "Create REST API routes under /api/agents/ for full CRUD + agent-friendly endpoints",
    status: "COMPLETED" as const,
    priority: "HIGH" as const,
    steps: [
      { title: "Projects CRUD (GET/POST list, GET/PATCH/DELETE by id)", type: "CREATE_FILE" as const, status: "COMPLETED" as const },
      { title: "Context endpoint (GET plain text)", type: "CREATE_FILE" as const, status: "COMPLETED" as const },
      { title: "Tasks CRUD with auto shortId generation", type: "CREATE_FILE" as const, status: "COMPLETED" as const },
      { title: "Task promote endpoint", type: "CREATE_FILE" as const, status: "COMPLETED" as const },
      { title: "Steps batch create and update endpoints", type: "CREATE_FILE" as const, status: "COMPLETED" as const },
      { title: "Plan generation endpoint with LLM integration", type: "CREATE_FILE" as const, status: "COMPLETED" as const },
    ],
  },
  {
    shortId: "TASK-3",
    title: "Navigation registration — nav, icons, favorites, home tile",
    description: "Register /agents in AppMainNav, navIcons, navFavorites, and HomeClient",
    status: "COMPLETED" as const,
    priority: "MEDIUM" as const,
    steps: [
      { title: "Add Bot icon + Agents nav item to NAV_ITEMS", type: "EDIT_FILE" as const, status: "COMPLETED" as const },
      { title: "Add /agents to pageScope + showBotUserControls + showBookmarkControl", type: "EDIT_FILE" as const, status: "COMPLETED" as const },
      { title: "Export NavAgentsIcon, NavAgentsTasksIcon, NavAgentsProjectsIcon", type: "EDIT_FILE" as const, status: "COMPLETED" as const },
      { title: "Add agents to FAVORITE_PAGE_OPTIONS", type: "EDIT_FILE" as const, status: "COMPLETED" as const },
      { title: "Add Agents tile to BOTTOM_TILES, change grid to 3 cols", type: "EDIT_FILE" as const, status: "COMPLETED" as const },
    ],
  },
  {
    shortId: "TASK-4",
    title: "Agents sub-nav component",
    description: "Create AgentsSubNav adapted from ToolsSubNav with Tasks and Projects items",
    status: "COMPLETED" as const,
    priority: "MEDIUM" as const,
    steps: [
      { title: "Create AgentsSubNav.tsx with AGENTS_NAV array", type: "CREATE_FILE" as const, status: "COMPLETED" as const },
      { title: "Adapt mobile bottom dock + expandable sheet", type: "CREATE_FILE" as const, status: "COMPLETED" as const },
      { title: "Adapt desktop floating side rail + detail panel", type: "CREATE_FILE" as const, status: "COMPLETED" as const },
    ],
  },
  {
    shortId: "TASK-5",
    title: "Agents layout + scaffolding",
    description: "Create layout.tsx, page.tsx (redirect), loading.tsx for agents section",
    status: "COMPLETED" as const,
    priority: "MEDIUM" as const,
    steps: [
      { title: "Create agents layout with AgentsSubNav integration", type: "CREATE_FILE" as const, status: "COMPLETED" as const },
      { title: "Create index page with redirect to /agents/tasks", type: "CREATE_FILE" as const, status: "COMPLETED" as const },
      { title: "Create loading skeleton", type: "CREATE_FILE" as const, status: "COMPLETED" as const },
    ],
  },
  {
    shortId: "TASK-6",
    title: "API client — typed fetch functions",
    description: "Create agents/api.ts with typed interfaces and agentsApi object",
    status: "COMPLETED" as const,
    priority: "HIGH" as const,
    steps: [
      { title: "Define TypeScript interfaces for all data types", type: "CREATE_FILE" as const, status: "COMPLETED" as const },
      { title: "Implement requestJson helper and qs utility", type: "CREATE_FILE" as const, status: "COMPLETED" as const },
      { title: "Implement all agentsApi methods (projects, tasks, steps, plan)", type: "CREATE_FILE" as const, status: "COMPLETED" as const },
    ],
  },
  {
    shortId: "TASK-7",
    title: "UI components — 10 components",
    description: "Create shared components: TaskStatusIcon, StepTypeIcon, PriorityBadge, ProjectBadge, StepTimeline, TaskRow, TaskCreateDialog, ContextPromptEditor, PromoteButton",
    status: "COMPLETED" as const,
    priority: "HIGH" as const,
    steps: [
      { title: "TaskStatusIcon — status to icon/color/spinner mapping", type: "CREATE_FILE" as const, status: "COMPLETED" as const },
      { title: "StepTypeIcon — step type to icon mapping", type: "CREATE_FILE" as const, status: "COMPLETED" as const },
      { title: "PriorityBadge — colored priority pill", type: "CREATE_FILE" as const, status: "COMPLETED" as const },
      { title: "ProjectBadge — color chip + name", type: "CREATE_FILE" as const, status: "COMPLETED" as const },
      { title: "StepTimeline — vertical timeline with expandable output", type: "CREATE_FILE" as const, status: "COMPLETED" as const },
      { title: "TaskRow — compact row with accordion expansion", type: "CREATE_FILE" as const, status: "COMPLETED" as const },
      { title: "TaskCreateDialog — two-phase create modal", type: "CREATE_FILE" as const, status: "COMPLETED" as const },
      { title: "ContextPromptEditor — collapsible markdown editor", type: "CREATE_FILE" as const, status: "COMPLETED" as const },
      { title: "PromoteButton — task to project promotion", type: "CREATE_FILE" as const, status: "COMPLETED" as const },
    ],
  },
  {
    shortId: "TASK-8",
    title: "Tasks page — list, filter, expand, create",
    description: "Create tasks page with ToolsPageShell, status/project filters, TaskRow list with inline expansion",
    status: "COMPLETED" as const,
    priority: "HIGH" as const,
    steps: [
      { title: "Page layout with ToolsPageShell + PageHeader", type: "CREATE_FILE" as const, status: "COMPLETED" as const },
      { title: "Status tab filter bar + project dropdown", type: "CREATE_FILE" as const, status: "COMPLETED" as const },
      { title: "Task list with DataPanel + TaskRow components", type: "CREATE_FILE" as const, status: "COMPLETED" as const },
      { title: "Inline actions: cancel, retry, promote", type: "CREATE_FILE" as const, status: "COMPLETED" as const },
      { title: "TaskCreateDialog integration", type: "CREATE_FILE" as const, status: "COMPLETED" as const },
    ],
  },
  {
    shortId: "TASK-9",
    title: "Projects page — cards, context, tasks",
    description: "Create projects page with expandable cards showing context prompt and project tasks",
    status: "COMPLETED" as const,
    priority: "HIGH" as const,
    steps: [
      { title: "Page layout with project card grid", type: "CREATE_FILE" as const, status: "COMPLETED" as const },
      { title: "ProjectCard with accordion expansion", type: "CREATE_FILE" as const, status: "COMPLETED" as const },
      { title: "ContextPromptEditor integration", type: "CREATE_FILE" as const, status: "COMPLETED" as const },
      { title: "CreateProjectForm dialog", type: "CREATE_FILE" as const, status: "COMPLETED" as const },
    ],
  },
  {
    shortId: "TASK-10",
    title: "Seed data + validation",
    description: "Create seed script that hydrates the system with its own implementation data for self-referential validation",
    status: "COMPLETED" as const,
    priority: "MEDIUM" as const,
    steps: [
      { title: "Create seed-agents.ts with project + task data", type: "CREATE_FILE" as const, status: "COMPLETED" as const },
      { title: "Run seed against database", type: "RUN_COMMAND" as const, status: "PENDING" as const },
      { title: "Verify UI displays seeded data correctly", type: "REVIEW" as const, status: "PENDING" as const },
    ],
  },
  {
    shortId: "TASK-11",
    title: "Docs decommission — migrate content to projects",
    description: "Migrate existing docs/ content into agent projects, then remove the original files",
    status: "QUEUED" as const,
    priority: "LOW" as const,
    steps: [
      { title: "Migrate docs/refactor/ into 'Frontend Refactor' project", type: "PLAN" as const, status: "PENDING" as const },
      { title: "Migrate docs/AI_AVATAR_VIDEO_ROADMAP.md into 'AI Avatar' project", type: "PLAN" as const, status: "PENDING" as const },
      { title: "Migrate docs/UNRAID*.md into 'Unraid Integration' project", type: "PLAN" as const, status: "PENDING" as const },
      { title: "Migrate remaining docs into relevant projects", type: "PLAN" as const, status: "PENDING" as const },
      { title: "Delete migrated files from docs/", type: "DELETE_FILE" as const, status: "PENDING" as const },
      { title: "Update AGENTS.md to reference agent task system", type: "EDIT_FILE" as const, status: "PENDING" as const },
    ],
  },
];

async function seed() {
  console.log("Seeding Agent Task System...\n");

  // Upsert the project
  const project = await prisma.agentProject.upsert({
    where: { name: "Agent Task System" },
    update: {
      contextPrompt: CONTEXT_PROMPT,
    },
    create: {
      name: "Agent Task System",
      description: "The agent task orchestration system itself — governance + visibility for agent work",
      contextPrompt: CONTEXT_PROMPT,
      color: "#3b82f6",
      icon: "layers",
    },
  });
  console.log(`✓ Project: ${project.name} (${project.id})`);

  // Create tasks
  for (const taskDef of TASKS) {
    // Check if task already exists
    const existing = await prisma.agentTask.findUnique({
      where: { shortId: taskDef.shortId },
    });
    if (existing) {
      console.log(`  ○ ${taskDef.shortId} already exists, updating status...`);
      await TaskUpdateHandler.run(SEED_ACTOR, (ctx) => ctx.writeStatus({
        taskId: existing.id,
        data: { status: taskDef.status, projectId: project.id },
      }));
      continue;
    }

    const task = await TaskUpdateHandler.run(SEED_ACTOR, (ctx) => ctx.createTask({
      shortId: taskDef.shortId,
      title: taskDef.title,
      description: taskDef.description,
      status: taskDef.status,
      priority: taskDef.priority,
      projectId: project.id,
      steps: taskDef.steps.map((s) => ({
        title: s.title,
        type: s.type,
        status: s.status,
        ...(s.status === "COMPLETED" ? { startedAt: new Date(), completedAt: new Date() } : {}),
      })),
    }));
    console.log(`  ✓ ${task.shortId}: ${task.title} [${task.status}] (${taskDef.steps.length} steps)`);
  }

  console.log("\n✓ Seed complete. Navigate to /agents to see the data.");
}

seed()
  .catch((e) => {
    console.error("Seed failed:", e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
