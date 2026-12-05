import { _electron as electron, expect, test, type Page } from "@playwright/test";
import type { Decision } from "@agent-router/schema";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import YAML from "yaml";

const ports = { port: 18787, adminPort: 18788 };
const apiUrl = `http://127.0.0.1:${ports.port}`;

function seedProfile(profile: string, codexModel?: string) {
  const configPath = path.join(profile, "router.yaml");
  if (!fs.existsSync(configPath)) {
    const workdir = path.join(profile, "workspace");
    fs.mkdirSync(workdir);
    const config = YAML.parse(fs.readFileSync("router.yaml", "utf8"));
    config.server = { ...config.server, ...ports };
    config.workdir = { default: workdir, allowedRoots: [workdir] };
    if (codexModel) {
      config.backends.fake.enabled = false;
      config.backends.codex.enabled = true;
      for (const alias of Object.keys(config.models)) config.models[alias] = { backend: "codex", id: codexModel };
    }
    fs.writeFileSync(configPath, YAML.stringify(config));
  }
}

function launchDesktop(profile: string, ...args: string[]) {
  seedProfile(profile);
  return electron.launch({
    executablePath: path.resolve("node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"),
    args: [path.resolve("apps/desktop"), `--user-data-dir=${profile}`, ...args],
    env: { ...process.env, ROUTER_LOG: "silent" },
  });
}

test("API key, chat, and decision history in the desktop app", async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ar-e2e-"));
  const realCodex = process.env.ROUTER_E2E_CODEX_MODEL;
  seedProfile(profile, realCodex);
  fs.writeFileSync(path.join(profile, ".onboarded"), "1");
  const app = await launchDesktop(profile);
  const page = await app.firstWindow();
  const titleBarHeight = await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]!;
    win.setSize(1000, 640);
    // The native window controls must be above the renderer, including during onboarding.
    return win.getContentBounds().y - win.getBounds().y;
  });
  expect(titleBarHeight).toBeGreaterThan(0);
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.reload({ waitUntil: "domcontentloaded" });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  // The desktop app injects the token: there is no login screen.
  await expect(page.getByLabel("Admin token")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
  await expect(page.locator("html")).toHaveClass(/\bdark\b/);
  await page.getByRole("link", { name: /API keys/i }).click();
  await page.getByRole("button", { name: "Create key" }).click();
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

  // The key really works against the OpenAI endpoint
  const r = await fetch(`${apiUrl}/v1/chat/completions`, { method: "POST", headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" }, body: JSON.stringify({ model: "auto", messages: [{ role: "user", content: "Reply with just the word READY." }] }) });
  expect(r.status).toBe(200);

  await page.getByRole("link", { name: "Models & backends" }).click();
  const autoCard = page.getByRole("heading", { name: "Auto routing" });
  await expect(autoCard).toBeVisible();
  await page.getByRole("button", { name: /Economy model/ }).click();
  await page.getByRole("option", { name: "Use primary model" }).click();
  await expect(page.getByText("Auto routing updated")).toBeVisible();
  expect(YAML.parse(fs.readFileSync(path.join(profile, "router.yaml"), "utf8")).profiles.balanced.economy).toBeUndefined();

  await expect(page.getByRole("button", { name: /Verify|Run check/ })).toHaveCount(0);
  await page.getByRole("link", { name: "Chat" }).click();
  await page.getByLabel("User message").fill("Reply with just the word Juniper.");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.locator("pre[aria-live=polite]")).toContainText(/Juniper/i, { timeout: 30_000 });
  await expect(page.getByRole("button", { name: /Dry run|Simulate/ })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Routing decision" })).toBeVisible();

  // History shows it
  const history = page.waitForResponse((res) => res.url().includes("/admin/api/decisions?") && new URL(res.url()).searchParams.get("limit") === "50");
  await page.getByRole("link", { name: "Decisions" }).click();
  await expect(page.getByRole("row").filter({ hasText: "Chat" }).first()).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "e2e-key" }).first()).toBeVisible();
  const { items } = await (await history).json() as { items: Decision[] };
  await test.step("virtualized history and live requests", () => checkVirtualTables(page, items[0]!));

  const main = page.getByRole("main");
  await page.getByRole("link", { name: "Overview" }).click();
  await expect(main.getByRole("heading", { name: "Overview" })).toBeVisible();
  await main.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  expect(await main.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await page.getByRole("link", { name: "Routing rules" }).click();
  await expect(main.getByRole("heading", { name: "Routing rules" })).toBeInViewport();
  expect(await main.evaluate((el) => el.scrollTop)).toBe(0);
  await page.getByRole("link", { name: "Skip to content" }).focus();
  await page.keyboard.press("Enter");
  await expect(main).toBeFocused();
  await expect(page).toHaveURL(/#\/rules$/);

  expect(errors).toEqual([]);
  const windowVisibleAfterClose = await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]!;
    win.close();
    return win.isVisible();
  });
  expect(windowVisibleAfterClose).toBe(false);
  expect((await fetch(`${apiUrl}/healthz`)).ok).toBe(true);
  await app.close();
});

test("choose a primary model and open the dashboard directly", async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ar-model-picker-"));
  const app = await launchDesktop(profile);
  try {
    const page = await app.firstWindow();
    await page.route("**/admin/api/detect", (route) => route.fulfill({
      json: { "claude-code": { ok: true }, codex: { ok: true } },
    }));
    await page.route("**/admin/api/backends/claude-code/models", (route) => route.fulfill({
      json: { models: [{ id: "fixture-claude", label: "Fixture Claude" }] },
    }));
    await page.route("**/admin/api/backends/codex/models", (route) => route.fulfill({
      json: { models: [
        { id: "fixture-codex", label: "Fixture Codex", recommended: true }, { id: "fixture-small", label: "Fixture Small", economy: true },
      ] },
    }));
    await page.reload();
    await expect(page.getByRole("button", { name: /demo/i })).toHaveCount(0);
    const primary = page.getByRole("combobox", { name: "Primary model ID" });
    await expect(page.getByText("Suggested model: Fixture Claude")).toBeVisible();
    await primary.press("ArrowDown");
    await page.getByRole("option", { name: /Fixture Claude/ }).click();
    await expect(primary).toHaveValue("fixture-claude");

    await page.getByRole("button", { name: /Backend/ }).click();
    await page.getByRole("option", { name: "Codex", exact: true }).click();
    await expect(primary).toHaveValue("");
    await expect(page.getByText("Suggested model: Fixture Codex")).toBeVisible();
    await primary.fill("custom-primary");
    await page.getByRole("button", { name: "Save & open dashboard" }).click();
    await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
    const settings = YAML.parse(fs.readFileSync(path.join(profile, "router.yaml"), "utf8"));
    expect(settings.models.primary).toEqual({ backend: "codex", id: "custom-primary" });
    expect(settings.models["auto-codex-economy"]).toMatchObject({ backend: "codex", id: "fixture-small" });
    expect(settings.models["auto-claude-code-recommended"]).toMatchObject({ backend: "claude-code", id: "fixture-claude" });
    expect(settings.backends["claude-code"].enabled).toBe(true);
    expect(settings.profiles.balanced).toMatchObject({ autoRouting: "primary", economy: "auto-codex-economy", default: { route: "primary" } });
    await page.getByRole("link", { name: "Models & backends" }).click();
    await expect(page.getByRole("switch", { name: "Let the primary model choose" })).toBeChecked();
  } finally {
    await app.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
});

test("fresh dev launches clear the database while preserving background startup", async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ar-background-"));
  try {
    // Leave first-run setup incomplete so the next launch must still offer onboarding.
    const first = await launchDesktop(profile, "--background", "--fresh-db");
    try {
      const page = await first.firstWindow();
      await expect(page.getByRole("heading", { name: "Welcome to Agent Router" })).toBeVisible();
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
      await expect(page.getByRole("heading", { name: "Welcome to Agent Router" })).toBeVisible();
      const keys = await page.evaluate(async () => {
        const response = await fetch("/admin/api/keys", {
          headers: { Authorization: `Bearer ${window.agentRouter?.adminToken}` },
        });
        return response.json();
      });
      expect(keys).toEqual([]);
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
    workdir: `/work/virtual-row-${i}`, virtualModel: `model-${i}`,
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
    await expect(page.getByRole("dialog").getByRole("heading", { name: /^model-98 → / })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("searchbox", { name: "Search decisions" }).fill("table-key-30");
    await expect(history.getByText("table-key-30", { exact: true })).toBeInViewport();
    expect(await history.evaluate((el) => el.scrollTop)).toBe(0);

    await page.getByRole("link", { name: "Live requests" }).click();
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
