# Routing

Pipeline (`packages/core/src/routing/engine.ts`):

1. **Profile** from the requested virtual model (`virtual_models`).
2. **Overrides** short-circuit classification: `X-Route-Backend`, `X-Route-Model`, or a model name like `codex/fast-coder`. Overrides must name a configured model (alias or concrete id), so the config is the allowlist.
3. **Features** (no LLM): token estimate, message count, code fences, stack traces, file paths, diff markers, per-type keyword hits, images, `max_tokens`, requested mode.
4. **Classify** → `{type, complexity, contextSize, confidence, source}`. Types include coding tasks, explain, qa, writing, marketing, seo, and video. Complexity is trivial, medium, or hard.
5. **Rules**, in order, first match wins. A rule matches when *every* condition it declares passes: `type`, `complexity`, `contextSize`, `mode` (lists), `keywords` (any, case-insensitive substring of the last user message), `regex` (case-insensitive, last user message, first 20k chars). A rule with no conditions never matches; use the profile default instead.
6. **Model selection.** For `auto`, a matching rule wins. Otherwise Auto can keep the previous model for a short follow-up or send lightweight read-only writing, marketing, explanations, and Q&A to the optional `economy` alias. The profile default is the primary model. Other virtual models can opt into an LLM classifier when confidence is below `confidenceThreshold`.
7. **Execute** along `[route, ...fallbacks]`. Fallback happens on unavailable / rate-limited / crash / timeout **before any output was streamed** and, in edit mode, before any tool ran. After streaming starts the error is surfaced; the model is never swapped silently. If every candidate is saturated the client gets 429.
8. **Record**: features, classification, every rule evaluated (with per-condition reasons), route, fallbacks tried, latency, tokens, cost.

Open **Decisions** after a request to see the selected route and its reason.

Choose Primary and Economy in **Models & backends → Auto routing**. Use an economy alias whose billing or quota behavior suits your setup. Rules mode uses local rules and heuristics without a separate classifier request. Add explicit routing rules for tasks such as SEO or video work when a configured backend has the relevant tools.

Enable **Let the primary model choose** (or set `autoRouting: primary` on the profile) to have the primary select a model directly for live `auto` requests. The candidate list comes from the profile's default route, fallbacks, economy alias, and rule routes. In this mode the rule conditions do not choose the model. The planner receives the current task, short conversation context, and model descriptions from configuration. The gateway validates its choice against the list of enabled, distinct candidates. Preview uses the primary without spending tokens. Sessions, permissions, and explicit overrides continue to apply.

Primary selection adds one model call when multiple eligible models exist, then runs the task on the selected model. Decisions shows routing-pass usage separately when the CLI reports it. If planning fails, the primary handles the task. The primary can consider cost and capabilities when choosing, but the CLI catalogs provide descriptions rather than live billing rates or integrations for tasks such as video editing.

For an `auto` conversation, reuse the same `X-Session-Id` and API key. The router reuses the native session for the same backend and concrete model. When the route changes, it sends the opening request and recent conversation excerpts, including recorded tool activity, in a handoff of about 12,000 characters. This handoff is assembled locally. Older turns remain in SQLite for the retention period. Auto sessions created by older versions start accumulating portable history on the next successful turn.

## Config reference

See `router.yaml`. Validation errors report file, path (`profiles.balanced.rules[1].route`) and reason. Invalid edits on disk keep the previous config active and surface the error; dashboard saves write `router.yaml` atomically and record a revertable history entry.
