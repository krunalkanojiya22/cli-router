import { _electron as electron, expect, test, type Page } from "@playwright/test";
import type { Decision } from "@agent-router/schema";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ports = { port: 18787, adminPort: 18788 };
const apiUrl = `http://127.0.0.1:${ports.port}`;
/** Stand-in for the `claude` CLI: answers `auth status`, model discovery, and prompts. Codex is deliberately missing. */
const fakeClaude = path.resolve("packages/core/test/fixtures/fake-claude.mjs");

function launchDesktop(profile: string, ...args: string[]) {
  return electron.launch({
    executablePath: path.resolve("node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"),
    args: [path.resolve("apps/desktop"), `--user-data-dir=${profile}`, ...args],
    env: {
      ...process.env, ROUTER_LOG: "silent", ROUTER_CLAUDE_COMMAND: fakeClaude, ROUTER_CODEX_COMMAND: "/nonexistent/codex",
      ROUTER_PORT: String(ports.port), ROUTER_ADMIN_PORT: String(ports.adminPort),
    },
  });
}

const adminGet = (page: Page, route: string) => page.evaluate(async (url) => {
  const response = await fetch(url, { headers: { Authorization: `Bearer ${window.agentRouter?.adminToken}` } });
  return response.json();
}, `/admin/api${route}`);

test("set up, create a key, use the Playground, and review activity in the desktop app", async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ar-e2e-"));
  const app = await launchDesktop(profile);
  try {
    const page = await app.firstWindow();
    const titleBarHeight = await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]!;
      win.setSize(1000, 640);
      // The native window controls must be above the renderer.
      return win.getContentBounds().y - win.getBounds().y;
    });
    expect(titleBarHeight).toBeGreaterThan(0);
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await page.reload({ waitUntil: "domcontentloaded" });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));

    // No login screen, and no separate onboarding: Setup is the home page and discovers everything itself.
    await expect(page.getByLabel("Admin token")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Setup" })).toBeVisible();
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);
    await expect(page.getByText(/9\.9\.9 \(fake claude\) · logged in · 1 model/)).toBeVisible();
    await expect(page.getByText("Codex CLI was not found.")).toBeVisible();
    await expect(page.getByText("Install it with `npm install -g @openai/codex`.")).toBeVisible();
    await expect(page.getByText(/chosen automatically/)).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Main model ID" })).toHaveValue("fixture-claude");
    // The four pages, and nothing from the old configuration UI.
    for (const name of ["Setup", "Playground", "Activity", "Settings"]) await expect(page.getByRole("link", { name, exact: true })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Primary" }).getByRole("link")).toHaveCount(4);

    await page.getByRole("link", { name: "Settings", exact: true }).click();
    await page.getByRole("tab", { name: "API keys" }).click();
    await page.getByRole("button", { name: "Create key" }).first().click();
    await page.getByRole("textbox", { name: "Name", exact: true }).fill("e2e-key");
    await page.getByRole("button", { name: "Create key" }).last().click();
    const secret = await page.getByTestId("secret").innerText();
    expect(secret).toMatch(/^sk-router-/);
    await page.getByRole("button", { name: "I’ve saved it" }).click();

    const theme = page.getByRole("switch", { name: "Dark mode" });
    await expect(theme).toBeChecked();
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    await expect(theme).not.toBeChecked();
    await theme.press("Space");
    await expect(theme).toBeChecked();
    await page.reload();
    await expect(theme).toBeChecked();

    // The key really works against the OpenAI endpoint, and the model list is just `auto`.
    const headers = { authorization: `Bearer ${secret}`, "content-type": "application/json" };
    const r = await fetch(`${apiUrl}/v1/chat/completions`, { method: "POST", headers, body: JSON.stringify({ model: "auto", messages: [{ role: "user", content: "Reply with just the word READY." }] }) });
    expect(r.status).toBe(200);
    expect(((await (await fetch(`${apiUrl}/v1/models`, { headers })).json()) as { data: { id: string }[] }).data.map((m) => m.id)).toEqual(["auto"]);

    await page.getByRole("link", { name: "Playground", exact: true }).click();
    await page.getByLabel("User message").fill("Juniper please reply");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.locator("pre[aria-live=polite]")).toContainText(/Juniper/i, { timeout: 30_000 });
    await expect(page.getByRole("heading", { name: "Routing decision" })).toBeVisible();

    // Activity > History shows both requests
    const history = page.waitForResponse((res) => res.url().includes("/admin/api/decisions?") && new URL(res.url()).searchParams.get("limit") === "50");
    await page.getByRole("link", { name: "Activity", exact: true }).click();
    await page.getByRole("tab", { name: "History" }).click();
    await expect(page.getByRole("row").filter({ hasText: "Playground" }).first()).toBeVisible();
    await expect(page.getByRole("row").filter({ hasText: "e2e-key" }).first()).toBeVisible();
    const { items } = await (await history).json() as { items: Decision[] };
    await test.step("virtualized history and live requests", () => checkVirtualTables(page, items[0]!));

    // Scroll position resets on navigation, and the skip link moves focus to the main region.
    const main = page.getByRole("main");
    await page.getByRole("link", { name: "Settings", exact: true }).click();
    await expect(main.getByRole("heading", { name: "Settings" })).toBeVisible();
    await main.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    expect(await main.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    await page.getByRole("link", { name: "Playground", exact: true }).click();
    await expect(main.getByRole("heading", { name: "Playground" })).toBeInViewport();
    expect(await main.evaluate((el) => el.scrollTop)).toBe(0);
    await page.getByRole("link", { name: "Skip to content" }).focus();
    await page.keyboard.press("Enter");
    await expect(main).toBeFocused();
    await expect(page).toHaveURL(/#\/playground$/);

    expect(errors).toEqual([]);
    const windowVisibleAfterClose = await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]!;
      win.close();
      return win.isVisible();
    });
    expect(windowVisibleAfterClose).toBe(false);
    expect((await fetch(`${apiUrl}/healthz`)).ok).toBe(true);
  } finally {
    await app.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
});

test("choose the main model on Setup and persist it", async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ar-main-model-"));
  const app = await launchDesktop(profile);
  try {
    const page = await app.firstWindow();
    const ready = (id: string, models: { id: string; label: string; recommended?: boolean }[]) => ({
      id, installed: true, version: "1.0.0", loggedIn: true, ready: true, models, checkedAt: Date.now(),
    });
    await page.route("**/admin/api/health", (route) => route.fulfill({
      json: {
        ready: true, main: { backend: "claude-code", id: "fixture-claude", alias: "claude-code:fixture-claude", source: "auto" },
        backends: [
          ready("claude-code", [{ id: "fixture-claude", label: "Fixture Claude" }]),
          ready("codex", [{ id: "fixture-codex", label: "Fixture Codex", recommended: true }, { id: "fixture-small", label: "Fixture Small" }]),
        ],
      },
    }));
    await page.reload();
    await expect(page.getByRole("button", { name: /demo/i })).toHaveCount(0);
    const mainModel = page.getByRole("combobox", { name: "Main model ID" });
    await expect(mainModel).toHaveValue("fixture-claude");
    await expect(page.getByRole("button", { name: "Save main model" })).toBeDisabled();

    await page.getByRole("button", { name: /CLI/ }).click();
    await page.getByRole("option", { name: "Codex", exact: true }).click();
    await expect(mainModel).toHaveValue("");
    await mainModel.press("ArrowDown");
    await page.getByRole("option", { name: /Fixture Small/ }).click();
    await expect(mainModel).toHaveValue("fixture-small");
    await mainModel.fill("custom-main");
    await page.getByRole("button", { name: "Save main model" }).click();
    await expect(page.getByText("Main model saved")).toBeVisible();
    await expect.poll(async () => ((await adminGet(page, "/settings")) as { settings: { mainModel: unknown } }).settings.mainModel)
      .toEqual({ backend: "codex", id: "custom-main" });

    await page.getByRole("button", { name: "Choose automatically" }).click();
    await expect.poll(async () => ((await adminGet(page, "/settings")) as { settings: { mainModel: unknown } }).settings.mainModel).toBeNull();
  } finally {
    await app.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
});

test("fresh dev launches clear the database while preserving background startup", async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ar-background-"));
  try {
    const first = await launchDesktop(profile, "--background", "--fresh-db");
    try {
      const page = await first.firstWindow();
      await expect(page.getByRole("heading", { name: "Setup" })).toBeVisible();
      expect(await first.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.isVisible())).toBe(false);
      expect((await fetch(`${apiUrl}/healthz`)).ok).toBe(true);
      const saved = await page.evaluate(async () => {
        const response = await fetch("/admin/api/keys", {
          method: "POST",
          headers: { Authorization: `Bearer ${window.agentRouter?.adminToken}`, "Content-Type": "application/json" },
          body: JSON.stringify({ name: "temporary-dev-key" }),
        });
        return response.status;
      });
      expect(saved).toBe(201);
    } finally { await first.close(); }
    await expect(fetch(`${apiUrl}/healthz`)).rejects.toThrow();

    const second = await launchDesktop(profile, "--background", "--fresh-db");
    try {
      const page = await second.firstWindow();
      await expect(page.getByRole("heading", { name: "Setup" })).toBeVisible();
      expect(await adminGet(page, "/keys")).toEqual([]);
      expect(fs.existsSync(path.join(profile, "data", "router.db"))).toBe(false);
      expect(await second.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.isVisible())).toBe(false);
      await second.evaluate(({ app }) => { app.emit("activate"); });
      await expect.poll(() => second.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.isVisible())).toBe(true);
    } finally { await second.close(); }
  } finally { fs.rmSync(profile, { recursive: true, force: true }); }
});

async function checkVirtualTables(page: Page, sample: Decision) {
  const rows = Array.from({ length: 100 }, (_, i): Decision => ({
    ...sample, id: `dec_virtual_${i}`, keyName: `table-key-${i}`, createdAt: sample.createdAt - i,
    workdir: `/work/virtual-row-${i}`, backend: "claude-code", model: `model-${i}`,
  }));
  const listRoute = "**/admin/api/decisions?*";
  const detailRoute = "**/admin/api/decisions/dec_virtual_*";
  await page.route(listRoute, (route) => {
    const params = new URL(route.request().url()).searchParams;
    const start = Number(params.get("cursor") ?? 0), limit = Number(params.get("limit"));
    const query = params.get("q");
    const filtered = query ? rows.filter((d) => d.keyName === query) : rows;
    const end = start + limit;
    return route.fulfill({ json: { items: filtered.slice(start, end), nextCursor: end < filtered.length ? String(end) : null } });
  });
  await page.route(detailRoute, (route) => route.fulfill({ json: rows.find((d) => route.request().url().endsWith(d.id)) }));
  try {
    await page.reload();
    await page.getByRole("tab", { name: "History" }).click();
    const history = page.getByRole("grid", { name: "Decisions" });
    const first = history.getByRole("row").filter({ has: page.getByText("table-key-0", { exact: true }) });
    await expect(first).toBeInViewport();
    await expect(history).toHaveAttribute("aria-rowcount", "51");
    expect(await history.getByRole("row").count()).toBeLessThan(25);

    await page.getByRole("button", { name: "Load more", exact: true }).click();
    await expect(history).toHaveAttribute("aria-rowcount", "101");
    await history.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    const last = history.getByRole("row").filter({ has: page.getByText("table-key-99", { exact: true }) });
    await expect(last).toBeInViewport();
    await expect(first).toHaveCount(0);
    await expect(history.getByRole("columnheader", { name: "Time", exact: true })).toBeInViewport();
    await last.focus();
    await page.keyboard.press("ArrowUp");
    await expect(history.getByRole("row").filter({ has: page.getByText("table-key-98", { exact: true }) })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog").getByRole("heading", { name: "Claude Code / model-98" })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("searchbox", { name: "Search decisions" }).fill("table-key-30");
    await expect(history.getByText("table-key-30", { exact: true })).toBeInViewport();
    expect(await history.evaluate((el) => el.scrollTop)).toBe(0);

    await page.getByRole("tab", { name: "Live" }).click();
    const live = page.getByRole("grid", { name: "Live requests" });
    await expect(live).toHaveAttribute("aria-rowcount", "41");
    expect(await live.getByRole("row").count()).toBeLessThan(25);
    await page.getByRole("button", { name: "Pause auto-scroll" }).click();
    await live.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await expect(live.getByText("/work/virtual-row-39", { exact: true })).toBeInViewport();
    await expect(live.getByRole("columnheader", { name: "Workdir" })).toBeInViewport();
    await page.getByRole("button", { name: "Resume auto-scroll" }).click();
    await expect.poll(() => live.evaluate((el) => el.scrollTop)).toBe(0);
  } finally {
    await page.unroute(listRoute);
    await page.unroute(detailRoute);
  }
}
