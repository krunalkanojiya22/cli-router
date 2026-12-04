# Backends

Each backend adapter implements `Backend` (`packages/core/src/backends/types.ts`): `isAvailable()` and `run(req, signal)` yielding `BackendEvent`s (`text_delta | tool | usage | raw | final | error`). Adapters never use a shell: arguments are an array, the prompt goes over **stdin**, and the child gets a minimal environment (`PATH`, `HOME`, locale, plus `ANTHROPIC_*`, `CLAUDE_*`, `OPENAI_*`, `CODEX_*` and proxy variables).

## Verified CLI flags

Recorded from `--help` and real runs on this machine (claude 2.1.336, codex-cli 0.174.0, 2026-12-04). Re-check with `claude --help` / `codex exec --help` after upgrading; these change.

### claude-code (`claude -p`)

| Purpose | Flags |
|---|---|
| Non-interactive, streamed | `-p --output-format stream-json --verbose --include-partial-messages` |
| Model | `--model <id-or-alias>` |
| Read-only (default) | `--permission-mode plan --disallowedTools Edit,Write,NotebookEdit,Bash` |
| Edit mode | `--permission-mode acceptEdits` |
| Default startup mode | `--safe-mode` when advertised by `claude --help` and `extraArgs` is omitted |
| No session on disk | `--no-session-persistence` (omitted for session opt-in) |
| Resume | `--resume <backend-session-id>` |
| Prompt | stdin |
| Working dir | the process `cwd` |

Event shapes used: `stream_event` → `content_block_delta.delta.text_delta` (text); `assistant` messages with `tool_use` content blocks (tool activity); `result` (usage, `total_cost_usd`, `is_error`, `session_id`). Fixture: `packages/core/test/fixtures/claude-hello.jsonl`.

### codex (`codex exec`)

| Purpose | Flags |
|---|---|
| Non-interactive JSONL | `exec --json` |
| Model | `-m <id>` |
| Sandbox | `-s read-only` (default) / `-s workspace-write` (edit) |
| Working dir | `-C <dir>` |
| Outside a git repo | `--skip-git-repo-check` |
| No session on disk | `--ephemeral` (omitted for session opt-in) |
| Resume | `exec [flags] resume <backend-session-id> -` |
| Prompt | `-` (stdin) |

Events: `thread.started`, `turn.started`, `item.completed` (`agent_message`, plus `command_execution` / `file_change` / `mcp_tool_call` / `web_search` mapped to tool activity), `turn.completed` (usage). The MCP and web-search mappings follow the documented event types.

`packages/core/test/fixtures/codex-tool-activity.jsonl` records a live Codex CLI 0.174.0 turn using `exec --json --skip-git-repo-check --ephemeral --ignore-user-config --ignore-rules -s workspace-write` in a temporary directory. The prompt asked Codex to read a synthetic `fixture.txt` with `cat` and append a line using `apply_patch`. The fixture replaces the thread UUID and absolute workdir and retains the observed JSONL event order and payload fields. The replay test checks that the two tool completions produce one entry each and that the turn still reports text and usage.

## Things worth knowing

- **Claude startup customizations.** The router checks `claude --help` once on the first Claude request. When `extraArgs` is omitted, supported releases get `--safe-mode` and older releases use normal Claude startup. Safe mode skips automatic `CLAUDE.md` loading, user and project hooks, and custom skills, plugins, and MCP servers. Normal login, the router's permission flags, and Claude's managed policy and managed hooks still apply. [Claude Code safe mode](https://code.claude.com/docs/en/debug-your-config#test-against-a-clean-configuration)
- **Customizing startup.** Set `backends.claude-code.extraArgs: []` to load your usual Claude customizations, including any local hooks you rely on. A nonempty list supplies the exact extra flags. Restart the router after a change. For Codex, `extraArgs: ["--ignore-user-config"]` is an explicit opt-in.
- Codex prints MCP/approval warnings to stderr; they are captured to logs, not returned to clients.
- `--model haiku` is passed through as-is; which model actually answers is decided by the CLI. Use **Verify** in the dashboard or `router doctor --verify` to confirm an id works.
- Chat Completions ignores client tool definitions (`X-Router-Warning`); Responses rejects them. The CLIs use their own tools, summarised in `x_router.tool_activity`.
- Images: neither adapter forwards images in v1; requests with images get a 400 (`unsupported_content`).

## Message flattening

`flattenMessages` (`backends/flatten.ts`): system/developer messages become an `<instructions>` block; a lone user message is passed verbatim; otherwise a `<conversation>` transcript of `User:` / `Assistant:` / `Tool result:` turns followed by "Respond to the final User message…". Covered by unit tests.

## fake backend

Deterministic; powers tests and demo mode. Prompt markers: `[[fail]]`, `[[rate_limit]]`, `[[hang]]`, `[[slow]]`, `[[tool]]`. Config: `latencyMs`, `failRate`.

The fake backend exercises session routing and IDs with deterministic echo output. Claude Code and Codex CLI supply conversational memory.
