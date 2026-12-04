import { _electron as electron, expect, test } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Full desktop flow on the fake backend: onboarding → create key → playground run → decision in history.
test("onboarding → key → playground run → decision appears in history", async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ar-e2e-"));
  const app = await electron.launch({
    executablePath: path.resolve("node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"),
    args: [path.resolve("apps/desktop"), `--user-data-dir=${profile}`],
    env: { ...process.env, ROUTER_LOG: "silent" },
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  // The desktop app injects the token: there is no login screen.
  await expect(page.getByLabel("Admin token")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Welcome to Agent Router" })).toBeVisible();

  // 1. Detect → demo mode
  await page.getByRole("button", { name: "Use demo mode" }).click();
  // 2. Models
  await page.getByRole("button", { name: "Save & continue" }).click();
  // 3. Starter profile
  await expect(page.getByRole("radiogroup", { name: "Starter profile" })).toBeVisible();
  await page.getByRole("button", { name: "Save & continue" }).click();
  // 4. First key — secret shown once
  await page.getByLabel("Key name").fill("e2e-key");
  await page.getByRole("button", { name: "Create key" }).click();
  const secret = await page.getByTestId("secret").innerText();
  expect(secret).toMatch(/^sk-router-/);
  await page.getByRole("button", { name: "I’ve saved it" }).click();
  // 5. Try it
  await expect(page.getByText("curl http://127.0.0.1:8787/v1/chat/completions").first()).toBeVisible();
  await page.getByRole("button", { name: "Open dashboard" }).click();

  // The key really works against the OpenAI endpoint
  const r = await fetch("http://127.0.0.1:8787/v1/chat/completions", { method: "POST", headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" }, body: JSON.stringify({ model: "auto", messages: [{ role: "user", content: "ping from e2e curl" }] }) });
  expect(r.status).toBe(200);

  // Playground run through the real pipeline
  await page.getByRole("link", { name: "Playground" }).click();
  await page.getByLabel("User message").fill("e2e playground hello");
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.getByText("[fake:").first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "Routing decision" })).toBeVisible();

  // History shows it
  await page.getByRole("link", { name: "Decisions" }).click();
  await expect(page.getByRole("row").filter({ hasText: "playground" }).first()).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "e2e-key" }).first()).toBeVisible();

  expect(errors).toEqual([]);
  await app.close();
});
