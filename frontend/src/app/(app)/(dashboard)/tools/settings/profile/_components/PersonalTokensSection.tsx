"use client";

import { useState } from "react";
import { Copy, KeyRound, Loader2, Trash2 } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/lib/ui";
import { useSaveSection } from "@/lib/ui/SaveBar";
import { confirmAction } from "@/lib/ui/confirmAction";
import LoadError from "../../../_components/LoadError";
import { claudeCodeTokenCommand, createPersonalToken, listPersonalTokens, revokePersonalToken } from "@/lib/auth/authClient";
import { formatRelativeTime } from "@/lib/dates";
import { copyToClipboard } from "@/lib/clipboard";

/**
 * TASK-2897: personal connection tokens. A token lets an outside app (Claude
 * Code, another BawtHub's MCP servers page) use BawtHub's MCP as you with no
 * browser sign-in. Shown once on creation; revoke ends access within a minute.
 */

const TOKENS_KEY = ["auth", "personal-tokens"] as const;

export default function PersonalTokensSection() {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [copyStatus, setCopyStatus] = useState("");
  const tokens = useQuery({ queryKey: TOKENS_KEY, queryFn: listPersonalTokens, retry: 1 });
  const refresh = () => void queryClient.invalidateQueries({ queryKey: TOKENS_KEY });
  const create = useMutation({ mutationFn: createPersonalToken, onSuccess: () => { setName(""); setCopyStatus(""); refresh(); } });
  const revoke = useMutation({ mutationFn: revokePersonalToken, onSuccess: refresh });
  useSaveSection({ dirty: !!name.trim(), discard: () => setName("") });
  const mcpUrl = tokens.data?.mcpUrl ?? null;
  const minted = create.data;

  async function copy(value: string) {
    setCopyStatus((await copyToClipboard(value)) ? "Copied." : "Couldn't copy automatically. Select and copy it.");
  }

  const askRevoke = async (token: { id: string; name: string }) => {
    if (await confirmAction({
      title: `Revoke “${token.name}”?`,
      description: "Whatever uses it loses access within a minute. A revoked token can't be brought back.",
      confirmLabel: "Revoke token",
    })) revoke.mutate(token.id);
  };

  return (
    <section className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-2)] p-4 sm:p-5" aria-labelledby="personal-tokens-title">
      <h2 id="personal-tokens-title" className="text-reading font-semibold text-[var(--text-primary)]">
        Connection tokens
      </h2>
      <p className="mt-0.5 text-caption text-[var(--text-secondary)]">
        Let an app such as Claude Code, another BawtHub or the bh command on another computer use your bots without a browser sign-in. Revoking a token ends its access within a minute.
      </p>

      {minted ? (
        <div className="mt-4 min-w-0 space-y-2 rounded-xl border border-[var(--border-default)] bg-[var(--surface-1)] p-3">
          <p className="text-body text-[var(--text-primary)]">Copy it now; it won&apos;t be shown again.</p>
          <pre className="min-w-0 select-all whitespace-pre-wrap break-all rounded-lg border border-[var(--border-default)] p-3 text-caption text-[var(--text-primary)]"><code>{minted.token}</code></pre>
          <Button variant="secondary" className="min-h-11" onClick={() => void copy(minted.token)}>
            <Copy aria-hidden className="h-4 w-4" /> Copy token
          </Button>
          {mcpUrl ? (
            <>
              <p className="text-body text-[var(--text-primary)]">
                For Claude Code, run this once in a terminal. For another BawtHub, add <code>{mcpUrl}</code> under MCP servers with Bearer token sign-in.
              </p>
              <pre className="min-w-0 select-all whitespace-pre-wrap break-all rounded-lg border border-[var(--border-default)] p-3 text-caption text-[var(--text-primary)]"><code>{claudeCodeTokenCommand(mcpUrl, minted.token)}</code></pre>
              <Button variant="secondary" className="min-h-11" onClick={() => void copy(claudeCodeTokenCommand(mcpUrl, minted.token))}>
                <Copy aria-hidden className="h-4 w-4" /> Copy command
              </Button>
            </>
          ) : null}
          <p role="status" className="text-caption text-[var(--text-secondary)]">{copyStatus}</p>
        </div>
      ) : null}

      <form
        className="mt-4 flex min-w-0 flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim() && !create.isPending) create.mutate(name.trim());
        }}
      >
        <input
          aria-label="Token name"
          placeholder="Name, e.g. Claude Code on my laptop"
          maxLength={80}
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="min-h-11 min-w-0 flex-1 rounded-lg border border-[var(--border-default)] bg-[var(--surface-1)] px-3 text-body text-[var(--text-primary)]"
        />
        <Button variant="secondary" className="min-h-11" type="submit" disabled={create.isPending || !name.trim()}>
          <KeyRound aria-hidden className="h-4 w-4" /> {create.isPending ? "Creating…" : "Create token"}
        </Button>
      </form>
      {create.isError ? <p role="alert" className="mt-2 text-body text-rose-200">{create.error.message}</p> : null}

      <div className="mt-4 space-y-2">
        {tokens.isPending ? (
          <p className="inline-flex items-center gap-2 text-body text-white/60">
            <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> Loading tokens…
          </p>
        ) : !tokens.data ? (
          <LoadError what="Connection tokens" load={tokens} />
        ) : tokens.data.tokens.length === 0 ? (
          <p className="text-body text-white/60">No connection tokens.</p>
        ) : (
          <><LoadError what="Connection tokens" load={tokens} /><ul className="space-y-2">
            {tokens.data.tokens.map((t) => (
              <li key={t.id} className="flex items-center gap-3 rounded-xl border border-white/10 px-3 py-2">
                <KeyRound aria-hidden className="h-4 w-4 shrink-0 text-white/60" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body font-medium text-white/90">{t.name}</span>
                  <span className="block truncate text-caption text-white/60">
                    Created {formatRelativeTime(t.createdAt)} · {t.lastUsedAt ? `last used ${formatRelativeTime(t.lastUsedAt)}` : "never used"}
                  </span>
                </span>
                <Button variant="secondary" size="sm" className="pointer-coarse:min-h-11 pointer-coarse:min-w-11" aria-label={`Revoke ${t.name}`} disabled={revoke.isPending} onClick={() => void askRevoke(t)}>
                  <Trash2 aria-hidden className="h-4 w-4" /> Revoke
                </Button>
              </li>
            ))}
          </ul></>
        )}
        {revoke.isError ? <p role="alert" className="text-body text-rose-200">{revoke.error.message}</p> : null}
      </div>
    </section>
  );
}
