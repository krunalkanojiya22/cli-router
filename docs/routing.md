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

Heuristics are intentionally simple and transparent. Use **Routing rules → Test this rule** (or `POST /admin/api/routing/simulate`) to see why a prompt went where it did.

Choose Primary and Economy in **Models & backends → Auto routing**. Use an economy alias whose billing or quota behavior suits your setup. Auto uses local rules and heuristics without a separate classifier request. Add explicit routing rules for tasks such as SEO or video work when a configured backend has the relevant tools.

For an `auto` conversation, reuse the same `X-Session-Id` and API key. The router reuses the native session for the same backend and concrete model. When the route changes, it sends the opening request and recent conversation excerpts, including recorded tool activity, in a handoff of about 12,000 characters. This handoff is assembled locally. Older turns remain in SQLite for the retention period. Auto sessions created by older versions start accumulating portable history on the next successful turn.

## Config reference

See `router.yaml`. Validation errors report file, path (`profiles.balanced.rules[1].route`) and reason. Invalid edits on disk keep the previous config active and surface the error; dashboard saves write `router.yaml` atomically and record a revertable history entry.
