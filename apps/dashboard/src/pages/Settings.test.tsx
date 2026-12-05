import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const settings = vi.fn(), saveSettings = vi.fn(), network = vi.fn(), checkWorkdir = vi.fn();
vi.mock("@/lib/api", async (orig) => ({
  ...(await orig<typeof import("@/lib/api")>()),
  adminApi: {
    settings: () => settings(), saveSettings: (...a: unknown[]) => saveSettings(...a), network: () => network(),
    checkWorkdir: (...a: unknown[]) => checkWorkdir(...a),
  },
}));

import Settings from "./Settings";

const doc = (lan: boolean) => ({
  settings: { mainModel: null, allowedModels: [], workdir: { default: "/w", allowedRoots: ["/w"] }, mode: "readonly", timeoutMs: 600_000, logging: { retentionDays: 30, redactPrompts: false, redactResponses: false }, server: { host: "127.0.0.1", lan, port: 8787, adminPort: 8788 } },
  main: null,
});

const renderSettings = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter><Settings /></MemoryRouter>
  </QueryClientProvider>,
);

beforeEach(() => {
  vi.clearAllMocks();
  settings.mockResolvedValue(doc(false));
  network.mockResolvedValue({ exposed: false, pendingRestart: false, port: 8787, addresses: [] });
  saveSettings.mockResolvedValue(doc(true));
  checkWorkdir.mockResolvedValue({ ok: true });
});

describe("Network access", () => {
  it("is off by default and saves the choice when switched on", async () => {
    const user = userEvent.setup();
    renderSettings();
    const toggle = await screen.findByRole("switch", { name: "Allow other devices on my network" });
    expect(toggle).not.toBeChecked();
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    await user.click(toggle);
    await waitFor(() => expect(saveSettings).toHaveBeenCalledWith({ server: { lan: true } }));
  });

  it("warns about the risk and asks for a restart once it is switched on but not yet applied", async () => {
    settings.mockResolvedValue(doc(true));
    network.mockResolvedValue({ exposed: false, pendingRestart: true, port: 8787, addresses: [] });
    renderSettings();
    expect(await screen.findByRole("note")).toHaveTextContent(/not encrypted/);
    expect(screen.getByText(/Restart the app to open the port/)).toBeInTheDocument();
    expect(screen.queryByText(/base URL/)).not.toBeInTheDocument();
  });

  it("shows the URLs other devices should use once the port is open", async () => {
    settings.mockResolvedValue(doc(true));
    network.mockResolvedValue({ exposed: true, pendingRestart: false, port: 8787, addresses: ["192.168.1.20"] });
    renderSettings();
    expect(await screen.findByText("http://192.168.1.20:8787/v1")).toBeInTheDocument();
  });
});
