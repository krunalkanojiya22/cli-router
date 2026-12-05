import { _electron as electron, expect, test, type Page } from "@playwright/test";
import type { Decision } from "@agent-router/schema";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import YAML from "yaml";

const ports = { port: 18787, adminPort: 18788 };
const apiUrl = `http://127.0.0.1:${ports.port}`;

function launchDesktop(profile: string, ...args: string[]) {
  const configPath = path.join(profile, "router.yaml");
  if (!fs.existsSync(configPath)) {
    const workdir = path.join(profile, "workspace");
    fs.mkdirSync(workdir);
    const config = YAML.parse(fs.readFileSync("router.yaml", "utf8"));
    config.server = { ...config.server, ...ports };
    config.workdir = { default: workdir, allowedRoots: [workdir] };
    fs.writeFileSync(configPath, YAML.stringify(config));
  }
  return electron.launch({
    executablePath: path.resolve("node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"),
    args: [path.resolve("apps/desktop"), `--user-data-dir=${profile}`, ...args],
    env: { ...process.env, ROUTER_LOG: "silent" },
  });
}

// Full desktop flow on the fake backend: onboarding → create key → playground run → decision in history.
test("onboarding → key → playground run → decision appears in history", async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ar-e2e-"));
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
  await expect(page.getByRole("heading", { name: "Welcome to Agent Router" })).toBeVisible();
  await expect(page.locator("html")).toHaveClass(/\bdark\b/);

  // 1. Detect → demo mode
  await page.getByRole("button", { name: "Use demo mode" }).click();
  // 2. Models
  await page.getByRole("button", { name: "Save & continue" }).click();
  // 3. First key — secret shown once
  await page.getByLabel("Key name").fill("e2e-key");
  await page.getByRole("button", { name: "Create key" }).click();
  const secret = await page.getByTestId("secret").innerText();
  expect(secret).toMatch(/^sk-router-/);
  await page.getByRole("button", { name: "I’ve saved it" }).click();
  // 4. Try it
  await expect(page.getByText(`curl ${apiUrl}/v1/chat/completions`).first()).toBeVisible();
  await page.getByRole("button", { name: "Open dashboard" }).click();

  const theme = page.getByRole("switch", { name: "Dark mode" });
  await expect(theme).toBeChecked();
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await expect(theme).not.toBeChecked();
  await theme.press("Space");
  await expect(theme).toBeChecked();
  await page.reload();
  await expect(theme).toBeChecked();

  // The key really works against the OpenAI endpoint
  const r = await fetch(`${apiUrl}/v1/chat/completions`, { method: "POST", headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" }, body: JSON.stringify({ model: "auto", messages: [{ role: "user", content: "ping from e2e curl" }] }) });
  expect(r.status).toBe(200);

  await page.getByRole("link", { name: "Models & backends" }).click();
  const autoCard = page.getByRole("heading", { name: "Auto routing" });
  await expect(autoCard).toBeVisible();
  await page.getByRole("button", { name: /Economy model/ }).click();
  await page.getByRole("option", { name: "Use primary model" }).click();
  await expect(page.getByText("Auto routing updated")).toBeVisible();
  expect(YAML.parse(fs.readFileSync(path.join(profile, "router.yaml"), "utf8")).profiles.balanced.economy).toBeUndefined();

  // Playground run through the real pipeline
  await page.getByRole("link", { name: "Playground" }).click();
  await page.getByLabel("User message").fill("e2e playground hello");
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.getByText("[fake:").first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "Routing decision" })).toBeVisible();

  // History shows it
  const history = page.waitForResponse((res) => res.url().includes("/admin/api/decisions?") && new URL(res.url()).searchParams.get("limit") === "50");
  await page.getByRole("link", { name: "Decisions" }).click();
  await expect(page.getByRole("row").filter({ hasText: "playground" }).first()).toBeVisible();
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

test("choose discovered and custom model IDs during onboarding", async () => {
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
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    const primary = page.getByRole("combobox", { name: "Primary model ID" });
    await expect(page.getByText("Suggested model: Fixture Claude")).toBeVisible();
    await primary.press("ArrowDown");
    await page.getByRole("option", { name: /Fixture Claude/ }).click();
    await expect(primary).toHaveValue("fixture-claude");

    await page.getByRole("button", { name: /Backend/ }).click();
    await page.getByRole("option", { name: "codex", exact: true }).click();
    await expect(primary).toHaveValue("");
    await expect(page.getByText("Suggested model: Fixture Codex")).toBeVisible();
    await expect(page.getByText(/Auto will use Fixture Small/)).toBeVisible();
    await page.getByRole("button", { name: "Save & continue" }).click();
    await expect(page.getByRole("heading", { name: "Create your first API key" })).toBeVisible();
    const settings = () => YAML.parse(fs.readFileSync(path.join(profile, "router.yaml"), "utf8"));
    expect(settings().models.primary).toEqual({ backend: "codex", id: "fixture-codex" });
    expect(settings().models["auto-economy"]).toEqual({ backend: "codex", id: "fixture-small" });
    expect(settings().profiles.balanced.economy).toBe("auto-economy");

    await page.getByRole("button", { name: "Back" }).click();
    await primary.fill("custom-primary");
    await page.getByRole("button", { name: "Save & continue" }).click();
    await expect(page.getByRole("heading", { name: "Create your first API key" })).toBeVisible();
    expect(settings().models.primary).toEqual({ backend: "codex", id: "custom-primary" });
    expect(settings().profiles.balanced.default.route).toBe("primary");
    expect(settings().profiles.balanced.economy).toBeUndefined();
  } finally {
    await app.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
});

test("background launch serves requests while hidden and quits cleanly", async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ar-background-"));
  try {
    // Leave first-run setup incomplete so the next launch must still offer onboarding.
    const first = await launchDesktop(profile, "--background");
    try {
      const page = await first.firstWindow();
      await expect(page.getByRole("heading", { name: "Welcome to Agent Router" })).toBeVisible();
      expect(await first.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.isVisible())).toBe(false);
      expect((await fetch(`${apiUrl}/healthz`)).ok).toBe(true);
    } finally { await first.close(); }
    await expect(fetch(`${apiUrl}/healthz`)).rejects.toThrow();

    const second = await launchDesktop(profile, "--background");
    try {
      const page = await second.firstWindow();
      await expect(page.getByRole("heading", { name: "Welcome to Agent Router" })).toBeVisible();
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
