# Routing

Pipeline (`packages/core/src/routing/engine.ts`):

1. **Health and candidates.** `HealthMonitor` supplies the ready CLIs and the models each one offers. Every discovered model is a candidate, unless the user limited the list with the `allowedModels` setting (Setup → Models the router may use; empty means all). The main model is always allowed, and overrides can only reach allowed models. Candidates are addressed as `backend:modelId` (for example `claude-code:haiku`). If no CLI is ready the request fails with `503 no_backend_ready`.
2. **Main model.** Resolved by `ConfigManager`: the saved `mainModel` setting if its CLI is ready (custom IDs are allowed even when undiscovered), otherwise an automatic pick (Claude Code first, then Codex; the recommended model or the first one). The Setup page shows which applies.
3. **Overrides** short-circuit delegation: `X-Route-Backend`, `X-Route-Model`, or a model name like `codex/gpt-x`. An override must name a discovered model, so the CLI catalogs are the allowlist.
4. **Eligibility.** Candidates are filtered for the request, for example models that cannot take images are dropped when the request has images. If only one candidate is eligible the router uses it and makes no planner call.
5. **Delegation.** The main model gets a planner prompt: the candidate list, the previous model of the conversation, the mode, short conversation context and the task. It replies with `{"model":"<backend:id>"}`. The gateway validates the choice against the eligible list. A malformed, unknown or failed reply keeps the main model. Previews in the dashboard (`/routing/simulate`) use the main model without spending tokens.
6. **Execute** along `[chosen, fallback]`. The single fallback prefers a different backend than the main model. Fallback happens on unavailable / rate-limited / crash / timeout **before any output was streamed** and, in edit mode, before any tool ran. After streaming starts the error is surfaced; the model is never swapped silently. If every candidate is saturated the client gets 429.
7. **Record**: the reason, the chosen route, fallbacks tried, latency, tokens and cost.

Reasons shown in Activity: "Main model delegated to X", "Main model kept the task", "Only one eligible model", "Main model unavailable for this request. Using an eligible alternative.", and for previews "Preview uses the main model. A live request lets it choose."

**Effort and speed hints.** `reasoning_effort` / `reasoning.effort` (or `X-Route-Effort`) goes to the CLI that runs the task, not to the routing call: `claude --effort <level>` and Codex `-c model_reasoning_effort="<level>"`. `none` and `minimal` become `low`; `ultra` becomes `max` for Claude. Speed is Codex-only: `speed: "fast"`, `service_tier: "priority"` or `X-Route-Speed: fast` runs Codex with `-c service_tier="priority"` (its Fast tier); everything else runs with `service_tier="default"`, set explicitly so the user's own Codex config cannot make it fast. Claude Code ignores speed. For a fast request the planner is also told that only Codex models benefit and to prefer one that can do the task. Unknown values are ignored.

Delegation adds one model call when several models are eligible, then runs the task on the selected model. Activity shows routing-pass usage separately when the CLI reports it. The main model can weigh capability and speed from the catalog descriptions; the CLI catalogs do not provide live billing rates.

## Conversations

Reuse the same `X-Session-Id` and API key for a conversation. The router reuses the native CLI session when the same backend and concrete model run the next turn. When the route changes, it sends the opening request and recent conversation excerpts, including recorded tool activity, in a handoff of about 12,000 characters, assembled locally. Older turns remain in SQLite for the retention period. Permissions, workdir checks and explicit overrides apply on every turn.

## Settings

Routing has one user-facing setting, the main model (Setup page, stored in SQLite). Workdir allowlist, default mode, timeout and logging live in Settings. There is no config file, rule list or profile.
