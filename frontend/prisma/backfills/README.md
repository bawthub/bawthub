# TASK-1147: guarded TASK-1144 review import

Only TASK-1144's **current** rev-4 Snark review has verified provenance: Snark's 2026-10-17 conversation explicitly records that he saved this verdict into `TASK-1144.response`. The source was fingerprinted at 13,283 characters, MD5 `6695487fd3cb1c73a66e17b6b97b521a`. Earlier reviews have no preserved bodies in task activity and must **not** be synthesized. No other task `response` is automatically classified as a review.

## Activation order (not performed by this PR)

A code merge is **not** a schema migration. After an approved merge/pull, the server's read-only `GET /api/tasks/reviews/availability` must report `{ "ready": false, "canWrite": false }` until both the new table and generated Prisma model exist. The UI preserves the existing Approve/Request Changes flow without writing review history while unready. Apply the new schema using the separately authorized, non-destructive `db-push-ui` and `db-generate-ui` workflow (stop on any data-loss warning); then verify `ready: true`, and test an authenticated review append/list before relying on review history. Never run the guarded import while readiness is false.

On unauthenticated dev (`dev.bawthub.com` without proxy identity), readiness can be true but `canWrite` remains false: existing human task actions still work, but no author is fabricated and no review entry is appended. Test human writes from a legitimately authenticated session; do not forge an `x-agent-bot-id` or proxy identity to make dev appear authenticated. Bot MCP attribution uses its existing server-facing identity path.

After the feature PR is merged and the new Prisma schema is applied via the authorized workflow:

1. Recheck the response fingerprint using the sanctioned DB wrapper:
   `pgq bawthub -tAc 'SELECT length(response), md5(response) FROM "AgentTask" WHERE "shortId" = '\''TASK-1144'\'';'`
   If it changed, **stop**; identify the new content/provenance before importing.
2. From this directory run `pgq bawthub -v ON_ERROR_STOP=1 -f TASK-1147-task-1144-snark-review.sql`. Expected first run: one imported review and one activity; rerun: zero and zero. Import timestamp is the time of import, *not* the review's original creation time.
3. Verify the imported row's author, verdict, source, body checksum, and unchanged response:
   `pgq bawthub -c 'SELECT r."actorId", r.stage, r.verdict, r.source, md5(r.body) AS review_md5, md5(t.response) AS original_md5 FROM "AgentTaskReview" r JOIN "AgentTask" t ON t.id = r."taskId" WHERE t."shortId" = '\''TASK-1144'\'' AND r.id = '\''task-1147-import-1144-snark-rev4'\'';'`
   Both hashes must match the fingerprint. Check the review appears under **Review history** before altering the legacy response.
4. Only after that verification, clear the **misattributed** response without changing the description, task status, or review:
   `pgq bawthub -c 'UPDATE "AgentTask" t SET response = NULL WHERE t."shortId" = '\''TASK-1144'\'' AND md5(t.response) = '\''6695487fd3cb1c73a66e17b6b97b521a'\'' AND EXISTS (SELECT 1 FROM "AgentTaskReview" r WHERE r."taskId" = t.id AND r.id = '\''task-1147-import-1144-snark-rev4'\'' AND r.body = t.response AND r.source = '\''IMPORTED'\'');'`
   Expected: `UPDATE 1`. `UPDATE 0` means stop and investigate; never remove a changed response. The full review text remains in the append-only row.

This is a **post-merge rollout procedure**, not a database change performed by the feature worktree or PR. A PR cannot activate a new table in the running dev/prod database on its own.
