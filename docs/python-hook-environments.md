# Python environments in Git hooks

The host and agent bridges share source files, but their Python interpreter
paths are different. A bridge must not recreate a host-owned `.venv` just to
run a commit hook.

After the usual task-branch checks, `pre-commit` uses uv's
`UV_PROJECT_ENVIRONMENT` setting:

- In an agent bridge (`BAWT_AGENT_BRIDGE=1`), the default is `.venv-bridge`.
- On the host, uv keeps its ordinary `.venv` default.
- An explicit `UV_PROJECT_ENVIRONMENT` is preserved on either side.

Both defaults are relative to the project, so each task worktree has its own
environments. The exported bridge setting also reaches nested `uv run` commands.
The hook still runs the full-file pre-commit stage; no checks are skipped.
The pre-push hook already uses `uv run --isolated --no-project` and checks the
exact pushed revision's gate receipt, without using either project environment.

This is a hook-local default, not a container-wide uv setting. For a separate
manual bridge-side `uv run` or `uv sync`, set `UV_PROJECT_ENVIRONMENT` explicitly
if the checkout also has a host-owned environment.
