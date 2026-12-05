import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BackendHealth } from "@agent-router/schema";

const health = vi.fn(), settings = vi.fn(), saveSettings = vi.fn(), refreshHealth = vi.fn();
vi.mock("@/lib/api", async (orig) => ({
  ...(await orig<typeof import("@/lib/api")>()),
  adminApi: {
    health: () => health(), settings: () => settings(),
    saveSettings: (...args: unknown[]) => saveSettings(...args), refreshHealth: () => refreshHealth(),
  },
}));

import Setup from "./Setup";

const claude: BackendHealth = {
  id: "claude-code", installed: true, version: "2.1.337", loggedIn: true, ready: true, checkedAt: 1,
  models: [{ id: "opus", label: "Opus" }, { id: "haiku", label: "Haiku" }],
};
const codexLoggedOut: BackendHealth = {
  id: "codex", installed: true, loggedIn: false, ready: false, models: [], checkedAt: 1,
  error: "Codex CLI is not logged in.", hint: "Run `codex login` in a terminal.",
};
const codexMissing: BackendHealth = {
  id: "codex", installed: false, loggedIn: null, ready: false, models: [], checkedAt: 1,
  error: "Codex CLI was not found.", hint: "Install it with `npm install -g @openai/codex`.",
};
const main = { backend: "claude-code", id: "opus", alias: "claude-code:opus", source: "auto" as const };
const settingsDoc = (mainModel: { backend: string; id: string } | null, allowedModels: { backend: string; id: string }[] = []) => ({
  settings: { mainModel, allowedModels, workdir: { default: "/w", allowedRoots: ["/w"] }, mode: "readonly", timeoutMs: 600_000, logging: { retentionDays: 30, redactPrompts: false, redactResponses: false }, server: { host: "127.0.0.1", port: 8787, adminPort: 8788 } },
  main,
});

const renderSetup = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter><Setup /></MemoryRouter>
  </QueryClientProvider>,
);

beforeEach(() => {
  vi.clearAllMocks();
  health.mockResolvedValue({ ready: true, main, backends: [claude, codexLoggedOut] });
  settings.mockResolvedValue(settingsDoc(null));
  saveSettings.mockResolvedValue(settingsDoc({ backend: "claude-code", id: "x" }));
  refreshHealth.mockResolvedValue({ ready: true, main, backends: [claude, codexLoggedOut] });
});

describe("Setup", () => {
  it("shows each CLI's state and tells the user how to fix one that is not ready", async () => {
    renderSetup();
    expect(await screen.findByText(/2\.1\.337 · logged in · 2 models/)).toBeInTheDocument();
    expect(screen.getByText("Codex CLI is not logged in.")).toBeInTheDocument();
    expect(screen.getByText("Run `codex login` in a terminal.")).toBeInTheDocument();
    expect(screen.getByText(/chosen automatically/)).toBeInTheDocument();
  });

  it("says plainly that nothing is ready, with install steps, and offers no main model yet", async () => {
    health.mockResolvedValue({ ready: false, main: null, backends: [{ ...claude, installed: false, ready: false, loggedIn: null, models: [], error: "Claude Code was not found.", hint: "Install it with `npm install -g @anthropic-ai/claude-code`." }, codexMissing] });
    renderSetup();
    expect(await screen.findByRole("alert")).toHaveTextContent(/No CLI is ready yet/);
    expect(screen.getByText("Install it with `npm install -g @openai/codex`.")).toBeInTheDocument();
    expect(screen.getByText("Available once a CLI is ready.")).toBeInTheDocument();
    expect(screen.queryByLabelText("Main model ID")).not.toBeInTheDocument();
  });

  it("saves a typed model ID as the main model, on the selected CLI", async () => {
    const user = userEvent.setup();
    renderSetup();
    const input = await screen.findByLabelText("Main model ID");
    const save = screen.getByRole("button", { name: "Save main model" });
    expect(save).toBeDisabled();
    await user.clear(input);
    await user.type(input, "my-custom-model");
    await user.click(save);
    await waitFor(() => expect(saveSettings).toHaveBeenCalledWith({ mainModel: { backend: "claude-code", id: "my-custom-model" } }));
  });

  it("returns to automatic selection", async () => {
    const user = userEvent.setup();
    settings.mockResolvedValue(settingsDoc({ backend: "claude-code", id: "opus" }));
    renderSetup();
    const auto = await screen.findByRole("button", { name: "Choose automatically" });
    await waitFor(() => expect(auto).toBeEnabled());
    await user.click(auto);
    await waitFor(() => expect(saveSettings).toHaveBeenCalledWith({ mainModel: null }));
  });

  it("lets the user limit routing to selected models, and always keeps the main model", async () => {
    const user = userEvent.setup();
    renderSetup();
    expect(await screen.findByText(/All 2 models are enabled/)).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /Opus.*main model/ })).toBeDisabled();
    const save = screen.getByRole("button", { name: "Save selection" });
    expect(save).toBeDisabled();
    await user.click(screen.getByRole("checkbox", { name: /Haiku/ }));
    expect(screen.getByText(/1 of 2 models are enabled/)).toBeInTheDocument();
    await user.click(save);
    await waitFor(() => expect(saveSettings).toHaveBeenCalledWith({ allowedModels: [{ backend: "claude-code", id: "opus" }] }));
  });

  it("selects or clears every model of one CLI, but never the main model", async () => {
    const user = userEvent.setup();
    renderSetup();
    await screen.findByText(/All 2 models are enabled/);
    await user.click(screen.getByRole("button", { name: "Clear all Claude Code models" }));
    expect(screen.getByText(/1 of 2 models are enabled/)).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /Opus/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /Haiku/ })).not.toBeChecked();
    await user.click(screen.getByRole("button", { name: "Select all Claude Code models" }));
    expect(screen.getByText(/All 2 models are enabled/)).toBeInTheDocument();
  });

  it("does not repeat the model ID when the label already contains it", async () => {
    renderSetup();
    await screen.findByText(/All 2 models are enabled/);
    expect(screen.getByRole("checkbox", { name: "Haiku" })).toBeInTheDocument();
  });

  it("returns to every model", async () => {
    const user = userEvent.setup();
    settings.mockResolvedValue(settingsDoc(null, [{ backend: "claude-code", id: "opus" }]));
    renderSetup();
    expect(await screen.findByText(/1 of 2 models are enabled/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Use all models" }));
    await waitFor(() => expect(saveSettings).toHaveBeenCalledWith({ allowedModels: [] }));
  });

  it("re-checks the CLIs on request", async () => {
    const user = userEvent.setup();
    renderSetup();
    await user.click(await screen.findByRole("button", { name: "Check again" }));
    await waitFor(() => expect(refreshHealth).toHaveBeenCalled());
  });
});
