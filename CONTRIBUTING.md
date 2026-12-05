# Contributing to Agent Router

Thanks for helping. Bug reports, fixes, docs and focused features are all welcome. By contributing you agree that your work is released under the [MIT License](LICENSE).

## Ways to help

- **Report a bug.** Open an issue with what you did, what you expected, what happened, your OS, Node version, and `claude --version` / `codex --version`. Attach the decision from **Activity** if a routing result looks wrong. Redact prompts and anything private first.
- **Suggest a feature.** Open an issue before starting large work so the design can be agreed first.
- **Test other platforms.** Only the macOS build has been run. Windows and Linux reports are very valuable.
- **Improve docs.** Fixes to the README and `docs/` are always welcome.

Security problems: please do not open a public issue. Use GitHub's private vulnerability reporting on the repository, or contact the maintainer directly.

## Setup

```bash
git clone https://github.com/krunalkanojiya22/cli-router.git
cd cli-router
npm install
npm run dev     # desktop app
```

You need Node.js 22+ and at least one logged-in CLI (`claude` or `codex`) to try real routing. Tests use a fake backend and need neither.

`better-sqlite3` is compiled per runtime. Run `npm run native:node` before tests or the headless CLI, and `npm run native:electron` before the desktop app or E2E. A `NODE_MODULE_VERSION` error means the wrong one is active.

## Before you open a pull request

```bash
npm run lint
npm run typecheck
npm test
npm run ci      # the full check, including the Electron E2E tests
```

Please keep these rules, which the project depends on:

- **No model ids in code.** Models come from CLI discovery or the user's setting.
- **No config file.** Settings go through `SettingsSchema` and `/admin/api/settings`.
- **Adapters:** argument arrays only, prompt over stdin, minimal environment, no shell.
- **Safety invariants stay green:** workdir traversal and symlink checks, edit-mode gating, abort kills the child process. Add a test for any new safety behaviour.
- **UI uses BoardUI.** Add components with `npx boardui@latest add <name> --yes` from `apps/dashboard`. Style with semantic tokens and `cx()`, no raw palette classes. See `apps/dashboard/AGENTS.md`. Files under `apps/dashboard/src/components/**` are vendored, so avoid editing them.
- **Test what you change.** Add or update vitest tests for backend behaviour. For routing or execution changes, also try the real Claude Code and Codex CLIs and mention the result in the PR.
- **Docs:** update the README and `docs/` when behaviour changes.

## Pull requests

1. Fork the repository and create a branch from `master`.
2. Keep each pull request to one change. Small is easier to review.
3. Write clear commit messages in the existing style (`feat:`, `fix:`, `docs:`, `build:`, `chore:`).
4. Describe what changed and why, and how you tested it. Include screenshots for UI changes.
5. Make sure `npm run ci` passes.

Project background, architecture and current decisions are in [AGENTS.md](AGENTS.md) and [docs/](docs/). Be kind and constructive in issues and reviews.
