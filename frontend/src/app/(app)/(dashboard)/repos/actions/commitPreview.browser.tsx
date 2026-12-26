// TASK-973: dev-only replay. All delivery requests are intercepted; no bot runs.
// (await import('/src/app/(app)/(dashboard)/repos/actions/commitPreview.browser.tsx')).runCommitPreviewBrowserTests()
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import DecisionActionButton from "./DecisionActionButton";
import type { DecisionAction } from "./buildDecisionPrompt";
import { AggregateCommitBar } from "../workspace/GroupedFileRail";
import CommitPreviewDialog from "@/app/chat/changedFiles/CommitPreviewDialog";
import { workspaceCommitSummary } from "./workspaceCommitPreview";
import { repoFileIdentityKey, type WorkspaceFile, type WorkspaceGroup } from "@/lib/repoWorkspace";

const file: WorkspaceFile = {
  repoId: "fixture-repo", repoKey: "fixture", repoName: "Fixture repository", repoPath: "/fixture",
  path: "frontend/src/a-very-long-directory-name/another-directory/changed-file.test.tsx",
  status: "M", staged: false, submodule: false, added: 29, deleted: 2,
};
const key = repoFileIdentityKey(file);
const group: WorkspaceGroup = {
  id: "turn:fixture", kind: "turn", title: "Fixture turn", fileKeys: [key], repoIds: [file.repoId],
  botIds: ["fixture-agent"], taskIds: ["TASK-fixture"],
};

export async function runCommitPreviewBrowserTests() {
  const results: { name: string; ok: boolean }[] = [];
  const check = (name: string, ok: unknown) => { results.push({ name, ok: !!ok }); };
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;inset:0;z-index:999;background:#0f172a;padding:16px";
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["bots"], [
    { slug: "fixture-agent", name: "Fixture agent", agent_backend: "fixture" },
    { slug: "fixture-other", name: "Other fixture agent", agent_backend: "fixture" },
  ]);
  const bodies: Record<string, unknown>[] = [];
  let responseStatus = 503;
  const pending: { release?: () => void } = {};
  let holdResponse = false;
  let pendingTemplates = 0;
  let failTemplate = false;
  const originalFetch = window.fetch;
  const contextRequests: string[] = [];
  let contextFailure = false;
  window.fetch = async (input, init) => {
    if (String(input).includes("/v1/agent-context/health")) {
      const url = new URL(String(input), location.href);
      contextRequests.push(url.search);
      if (contextFailure) return new Response("Fixture unavailable", { status: 503 });
      const other = url.searchParams.get("bot_id") === "fixture-other";
      return Response.json({
        bot_id: url.searchParams.get("bot_id"), user_id: url.searchParams.get("user"), session_id: "fixture-session",
        state: other ? "critical" : "healthy", resident_prompt_tokens: other ? 950000 : 125000,
        effective_ceiling_tokens: 1000000, remaining_tokens: other ? 50000 : 875000,
        usage_ratio: other ? 0.95 : 0.125, usage_observed_at: "2026-09-29T01:00:00Z",
      });
    }
    if (String(input).includes("/v1/prompts/repos.workspace.")) {
      if (failTemplate) return Response.json({ valid: false, errors: ["Fixture template unavailable"] }, { status: 503 });
      pendingTemplates++;
      try { return await originalFetch(input, init); }
      finally { pendingTemplates--; }
    }
    if (String(input).includes("inter-bot-deliveries")) {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      if (holdResponse) await new Promise<void>(resolve => { pending.release = resolve; });
      return new Response(responseStatus === 200 ? "{}" : "Fixture delivery failed", { status: responseStatus });
    }
    return originalFetch(input, init);
  };
  const render = (node: React.ReactNode) => flushSync(() => {
    root.render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
  });
  const settle = async () => {
    for (let i = 0; i < 100; i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
      if (!pendingTemplates) return;
    }
    throw new Error("Prompt registry did not settle");
  };
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"][aria-label="Review commit request"]');
  const button = (container: ParentNode, label: string) => [...container.querySelectorAll<HTMLButtonElement>("button")]
    .find(node => node.textContent?.trim() === label)!;
  const click = (node: HTMLElement) => flushSync(() => node.click());
  const edit = (node: HTMLTextAreaElement, value: string) => flushSync(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(node, value);
    node.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const decision = (fingerprint = "reviewed-fingerprint", files = [file], action: DecisionAction = "commit-turn") => (
    <DecisionActionButton action={action} group={group} fingerprint={fingerprint} files={files}
      attributionByKey={{}} targetBotId="fixture-agent" userId="fixture-user" taskId="TASK-fixture" />
  );
  try {
    render(decision());
    click(button(host, "Request commit of this turn"));
    await settle();
    check("group commit opens the shared preview without dispatch", dialog() && bodies.length === 0);
    check("file diffstat is visible and evidence is collapsed", dialog()!.textContent?.includes("+29") && !dialog()!.querySelector("details")!.open);
    check("reset row shows recipient usage and remaining context", dialog()!.textContent?.includes("125k / 1.00M tokens · 13% used")
      && dialog()!.textContent?.includes("875k tokens remaining") && dialog()!.textContent?.includes("Latest report"));
    check("context request uses reviewed user and selected recipient", contextRequests.some(query => query.includes("bot_id=fixture-agent") && query.includes("user=fixture-user")));
    check("context observation never auto-selects reset", !dialog()!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked);
    const submit = button(dialog()!, "Send commit request");
    submit.focus();
    submit.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    check("keyboard focus wraps within preview", document.activeElement === dialog()!.querySelector("button"));
    let textarea = dialog()!.querySelector("textarea")!;
    check("editable request contains paths, not the JSON dump", textarea.value.includes(file.path) && !textarea.value.includes('"candidates"'));
    edit(textarea, `${textarea.value}\nUser edit: run focused tests first.`);
    render(decision("new-fingerprint", [{ ...file, path: "not-reviewed.ts" }], "review"));
    await settle();
    textarea = dialog()!.querySelector("textarea")!;
    check("poll refresh cannot replace reviewed files or user edits", textarea.value.includes("User edit:") && !dialog()!.textContent?.includes("not-reviewed.ts"));
    const select = dialog()!.querySelector("select")!;
    flushSync(() => { select.value = "fixture-other"; select.dispatchEvent(new Event("change", { bubbles: true })); });
    check("recipient switch immediately clears the old context", !dialog()!.querySelector('[role="status"]')!.textContent?.includes("125k"));
    await settle();
    check("recipient switch displays the new conversation context", dialog()!.textContent?.includes("95% used") && dialog()!.textContent?.includes("Near limit"));
    contextFailure = true;
    await client.invalidateQueries({ queryKey: ["agent-context", "health"] });
    await settle();
    check("failed context refresh hides stale numbers without blocking delivery", dialog()!.textContent?.includes("Context unavailable")
      && !dialog()!.querySelector('[role="status"]')!.textContent?.includes("95%") && !button(dialog()!, "Send commit request").disabled);
    contextFailure = false;
    click(dialog()!.querySelector<HTMLInputElement>('input[type="checkbox"]')!);
    click(button(dialog()!, "Send commit request"));
    await settle();
    check("failure stays open with edits and error", dialog()?.querySelector('[role="alert"]')?.textContent === "Fixture delivery failed" && dialog()?.querySelector("textarea")?.value.includes("User edit:"));
    const body = bodies[0];
    const message = String(body.message);
    check("edited request plus complete evidence are delivered exactly", message === `${textarea.value}\n\n${dialog()!.querySelector("pre")!.textContent}`);
    check("reviewed fingerprint, task and user survive refresh", message.includes("reviewed-fingerprint") && !message.includes("new-fingerprint") && body.task_id === "TASK-fixture" && body.author_entity_id === "fixture-user");
    check("recipient and reset option reach delivery", body.target_bot_id === "fixture-other" && body.session_policy === "reset_retain_history" && body.prefer_steer === false);
    responseStatus = 200;
    holdResponse = true;
    click(button(dialog()!, "Send commit request"));
    await settle();
    check("sending disables duplicate sends and cancellation", button(dialog()!, "Sending…").disabled && button(dialog()!, "Cancel").disabled);
    flushSync(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    check("Escape cannot dismiss an in-flight send", !!dialog());
    pending.release?.();
    await settle();
    holdResponse = false;
    check("unchanged retry uses same idempotency key", bodies[0].idempotency_key === bodies[1].idempotency_key);
    check("success closes preview and reports recipient", !dialog() && host.textContent?.includes("Sent to fixture-other"));

    render(<AggregateCommitBar selectedKeys={new Set([key])} groups={[group]} filesByKey={{ [key]: file }}
      attributionByKey={{}} fingerprint="batch-fingerprint" userId="fixture-user" onClear={() => {}} />);
    click(button(host, "Commit selected"));
    await settle();
    check("selected-file commits use the same review UI", !!dialog() && dialog()!.querySelector("textarea")!.value.includes("Aggregate commit request"));
    let escapedSelection = false;
    const selectionEscape = () => { escapedSelection = true; };
    document.addEventListener("keydown", selectionEscape);
    flushSync(() => dialog()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    document.removeEventListener("keydown", selectionEscape);
    check("Escape cancels preview without clearing batch selection", !dialog() && !escapedSelection && bodies.length === 2);
    click(button(host, "Commit selected"));
    await settle();
    click(button(dialog()!, "Send commit request"));
    await settle();
    check("batch confirm delivers reviewed scope and action", String(bodies[2]?.message).includes("batch-fingerprint") && (bodies[2]?.metadata as Record<string, unknown>)?.action === "commit-aggregate");

    render(<DecisionActionButton compact action="commit-bot" group={group} fingerprint="header-fingerprint"
      files={[file]} attributionByKey={{}} targetBotId="fixture-agent" userId="fixture-user" />);
    const quickCommit = button(host, "Request commit");
    check("header action has a compact label, full accessible name and touch target",
      quickCommit.getAttribute("aria-label") === `Request commit of bot changes · ${group.title}`
      && quickCommit.getBoundingClientRect().height >= 44);
    click(quickCommit);
    await settle();
    check("quick commit opens the same preview without dispatch", !!dialog() && bodies.length === 3
      && dialog()!.querySelector("textarea")!.value.includes("header-fingerprint"));
    click(button(dialog()!, "Cancel"));
    check("cancelling quick commit sends nothing", !dialog() && bodies.length === 3);
    render(<DecisionActionButton compact action="commit-safe" group={group} fingerprint="header-fingerprint"
      files={[file]} attributionByKey={{}} targetBotId="fixture-agent" userId="fixture-user" />);
    check("safe-only header commits retain their scope label", !!button(host, "Request safe commit"));
    render(<DecisionActionButton compact action="review" group={group} fingerprint="header-fingerprint"
      files={[file]} attributionByKey={{}} targetBotId="fixture-agent" userId="fixture-user" />);
    check("review-only groups never advertise a commit", !!button(host, "Review") && !button(host, "Request commit"));
    render(<DecisionActionButton compact action="commit-bot" group={group} fingerprint="header-fingerprint"
      files={[file]} attributionByKey={{}} targetBotId={null} userId="fixture-user" />);
    check("header commit keeps missing-recipient guard", button(host, "Request commit").disabled);
    render(<DecisionActionButton compact action="commit-bot" group={group} fingerprint="header-fingerprint"
      files={[file]} attributionByKey={{}} targetBotId="fixture-agent" userId=" " />);
    check("header commit keeps missing-user guard", button(host, "Request commit").disabled);

    let chatMessage = "";
    render(<CommitPreviewDialog state={{ phase: "ready", summary: workspaceCommitSummary([file]), prompt: "Original chat request" }}
      onConfirm={message => { chatMessage = message; }} onCancel={() => {}} />);
    edit(dialog()!.querySelector("textarea")!, "Edited chat request");
    click(button(dialog()!, "Send commit request"));
    check("chat caller still gets only its edited message", chatMessage === "Edited chat request" && !dialog()?.querySelector("select"));
    edit(dialog()!.querySelector("textarea")!, " ");
    check("blank edited requests cannot be submitted", button(dialog()!, "Send commit request").disabled);
    edit(dialog()!.querySelector("textarea")!, "Readable chat request");
    const bounds = dialog()!.querySelector("textarea")!.getBoundingClientRect();
    check("dialog fits current viewport", bounds.left >= 0 && bounds.right <= window.innerWidth && document.documentElement.scrollWidth <= window.innerWidth);
    render(<CommitPreviewDialog state={{ phase: "ready", summary: workspaceCommitSummary(
      Array.from({ length: 9 }, (_, index) => ({ ...file, path: `file-${index}.ts` })),
    ), prompt: "Large scope" }} onConfirm={() => {}} onCancel={() => {}} />);
    const extra = dialog()!.querySelector("details")!;
    check("large file lists start collapsed without dropping scope", !extra.open && extra.querySelectorAll("li").length === 3 && dialog()!.textContent?.includes("9 files"));
    click(extra.querySelector("summary")!);
    check("remaining files are available on demand", extra.open && extra.textContent?.includes("file-8.ts"));
    for (const action of ["find-owner", "review"] as const) {
      render(<DecisionActionButton key={action} action={action} group={group} fingerprint="investigation-fingerprint"
        files={[file]} attributionByKey={{}} targetBotId="fixture-agent" userId="fixture-user" />);
      const count = bodies.length;
      click(button(host, action === "find-owner" ? "Find owner" : "Review & resolve"));
      await settle();
      check(`${action} requires confirmation before delivery`, bodies.length === count && !!host.querySelector('[role="dialog"]'));
      render(<DecisionActionButton key={action} action="commit-bot" group={group} fingerprint="unreviewed-refresh"
        files={[{ ...file, path: "not-reviewed.ts" }]} attributionByKey={{}} targetBotId="fixture-other" userId="changed-user" />);
      click(button(host, "Send request ▸"));
      await settle();
      const sent = bodies[count];
      const text = String(sent?.message);
      check(`${action} sends read-only investigation instructions, not staging orders`,
        text.includes("READ-ONLY") && text.includes("Do not commit.") && text.includes("outside the listed scope")
        && !text.includes("Use independent staging") && !text.includes("Report commit hashes"));
      check(`${action} preserves fingerprint, evidence and action metadata`, text.includes("investigation-fingerprint")
        && text.includes('"repository_id"') && (sent?.metadata as Record<string, unknown>)?.action === action);
      check(`${action} stays read-only with frozen scope and recipient after polling changes the action`,
        !text.includes("unreviewed-refresh") && !text.includes("not-reviewed.ts")
        && sent?.target_bot_id === "fixture-agent" && sent?.author_entity_id === "fixture-user");
    }
    failTemplate = true;
    render(<DecisionActionButton key="template-error" action="commit-turn" group={group} fingerprint="retry-fingerprint"
      files={[file]} attributionByKey={{}} targetBotId="fixture-agent" userId="fixture-user" />);
    const deliveriesBeforeFailure = bodies.length;
    click(button(host, "Request commit of this turn"));
    await settle();
    check("registry failure is visible and blocks commit delivery", !!dialog()?.querySelector('[role="alert"]')
      && button(dialog()!, "Send commit request").disabled && bodies.length === deliveriesBeforeFailure);
    failTemplate = false;
    click(button(dialog()!, "Retry loading prompt"));
    await settle();
    check("registry retry loads the DB prompt into the same frozen review", dialog()?.querySelector('textarea')?.value.includes("retry-fingerprint")
      && !button(dialog()!, "Send commit request").disabled);
    click(button(dialog()!, "Cancel"));
    failTemplate = true;
    render(<DecisionActionButton key="investigation-error" action="find-owner" group={group} fingerprint="failed-investigation"
      files={[file]} attributionByKey={{}} targetBotId="fixture-agent" userId="fixture-user" />);
    click(button(host, "Find owner"));
    await settle();
    click(button(host, "Send request ▸"));
    await settle();
    check("missing investigation template keeps confirmation open without sending data-only fallback",
      !!host.querySelector('[role="alert"]') && bodies.length === deliveriesBeforeFailure);
    return { width: window.innerWidth, results };
  } finally {
    pending.release?.();
    flushSync(() => root.unmount());
    host.remove();
    client.clear();
    window.fetch = originalFetch;
  }
}
