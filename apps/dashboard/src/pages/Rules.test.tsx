import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const RAW = `profiles:
  balanced:
    default: { route: fast-coder, fallbacks: [] }
    rules:
      - name: quick edits
        when: { type: [code-edit] }
        route: fast-coder
        fallbacks: []
`;
const parsed = {
  models: { "fast-coder": { backend: "fake", id: "x" }, "heavy-reasoner": { backend: "fake", id: "y" } },
  profiles: { balanced: { classifier: { llmFallback: false, confidenceThreshold: 0.6 }, default: { route: "fast-coder", fallbacks: [] },
    rules: [{ name: "quick edits", when: { type: ["code-edit"] }, route: "fast-coder", fallbacks: [] }] } },
};
const saveConfig = vi.fn();
vi.mock("@/lib/api", async (orig) => ({
  ...(await orig<typeof import("@/lib/api")>()),
  adminApi: {
    config: async () => ({ raw: RAW, parsed, file: "router.yaml", reloadError: null }),
    history: async () => [], saveConfig: (...a: unknown[]) => saveConfig(...a), revert: vi.fn(),
  },
}));

import Rules from "./Rules";
const renderPage = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><Rules /></MemoryRouter></QueryClientProvider>);

describe("rule editor validation", () => {
  beforeEach(() => saveConfig.mockReset());

  it("flags an invalid regex live, next to the field", async () => {
    const user = userEvent.setup();
    renderPage();
    const regex = await screen.findByLabelText(/Regex/);
    await user.type(regex, "(unclosed");
    expect(await screen.findByText(/Invalid regular expression|Unterminated group/i)).toBeInTheDocument();
    await user.clear(regex); await user.type(regex, "^fix");
    expect(await screen.findByText("Valid regex")).toBeInTheDocument();
  });

  it("shows the unsaved-changes bar once edited, and Discard clears it", async () => {
    const user = userEvent.setup();
    renderPage();
    const name = await screen.findByLabelText("Name");
    expect(screen.queryByRole("region", { name: "Unsaved changes" })).toBeNull();
    await user.type(name, " v2");
    const bar = await screen.findByRole("region", { name: "Unsaved changes" });
    await user.click(screen.getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Unsaved changes" })).toBeNull());
    expect(bar).toBeTruthy();
  });

  it("places server validation errors next to the offending field", async () => {
    const user = userEvent.setup();
    saveConfig.mockResolvedValue({ ok: false, issues: [{ path: "profiles.balanced.rules[0].route", message: "model alias 'ghost' is not defined under models" }] });
    renderPage();
    await user.type(await screen.findByLabelText("Name"), "!");
    await user.click(await screen.findByRole("button", { name: "Review & save" }));
    await user.click(await screen.findByRole("button", { name: /^Save$/ }));
    const alert = await screen.findByText(/model alias 'ghost' is not defined/);
    expect(alert).toBeInTheDocument();
    expect(alert.closest("[role=alert]") ?? alert).toHaveAttribute("role", "alert");
  });
});
