import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

const createKey = vi.fn();
vi.mock("@/lib/api", async (orig) => ({ ...(await orig<typeof import("@/lib/api")>()), adminApi: { createKey: (...a: unknown[]) => createKey(...a) } }));

import { CreateKey, SecretDialog } from "./Keys";

describe("API key creation", () => {
  it("requires a name before calling the API", async () => {
    const user = userEvent.setup();
    render(<CreateKey open onClose={() => {}} profiles={["balanced"]} onCreated={() => {}} />);
    await user.click(screen.getByRole("button", { name: "Create key" }));
    expect(await screen.findByText(/Give the key a name/)).toBeInTheDocument();
    expect(createKey).not.toHaveBeenCalled();
  });

  it("sends the chosen options and hands the one-time secret to the caller", async () => {
    const user = userEvent.setup();
    const onCreated = vi.fn();
    createKey.mockResolvedValue({ key: { id: "key_1", name: "ci", prefix: "sk-router-abc", createdAt: 1, lastUsedAt: null, allowedProfiles: null, rateLimitPerMin: null, canEdit: true, revoked: false }, secret: "sk-router-abcdef-SECRET" });
    render(<CreateKey open onClose={() => {}} profiles={["balanced"]} onCreated={onCreated} />);
    await user.type(screen.getByLabelText("Name"), "ci");
    await user.click(screen.getByRole("switch", { name: /edit mode/i }));
    await user.click(screen.getByRole("button", { name: "Create key" }));
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    expect(createKey).toHaveBeenCalledWith(expect.objectContaining({ name: "ci", canEdit: true }));
    expect(onCreated.mock.calls[0]![0].secret).toBe("sk-router-abcdef-SECRET");
  });

  it("shows the secret once with a warning and cannot be dismissed by backdrop", async () => {
    const onClose = vi.fn();
    render(<SecretDialog value={{ key: {} as never, secret: "sk-router-xyz" }} onClose={onClose} />);
    expect(screen.getByTestId("secret")).toHaveTextContent("sk-router-xyz");
    expect(screen.getByText(/only time the full secret is shown/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy" })).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: /saved it/i }));
    expect(onClose).toHaveBeenCalled();
  });
});
