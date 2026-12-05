import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, safeStorage, shell, Tray } from "electron";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { newAdminToken, startGateway, type RunningGateway } from "@agent-router/core";

// ---- paths -----------------------------------------------------------------
const userData = app.getPath("userData");
const configPath = path.join(userData, "router.yaml");
const tokenPath = path.join(userData, "admin-token.bin");
const firstRunFlag = path.join(userData, ".onboarded");
const startHidden = process.argv.includes("--background");
const freshDevDatabase = !app.isPackaged && process.argv.includes("--fresh-db");
const resource = (p: string) => (app.isPackaged ? path.join(process.resourcesPath, p) : path.resolve(__dirname, "../../..", p === "dashboard" ? "apps/dashboard/dist" : p));

let gateway: RunningGateway | null = null;
let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
let gatewayError: string | null = null;

/** Admin token lives encrypted with the OS keychain (safeStorage); never on the renderer's disk or in localStorage. */
function loadAdminToken(): string {
  try {
    if (fs.existsSync(tokenPath) && safeStorage.isEncryptionAvailable())
      return safeStorage.decryptString(fs.readFileSync(tokenPath));
  } catch { /* fall through and regenerate */ }
  const t = newAdminToken();
  if (safeStorage.isEncryptionAvailable()) fs.writeFileSync(tokenPath, safeStorage.encryptString(t), { mode: 0o600 });
  return t; // without a keychain the token is per-launch only: safer than writing plaintext
}

/** GUI apps on macOS don't inherit the login shell's PATH, so `claude`/`codex` would look missing. */
function fixPath() {
  const extra = ["/opt/homebrew/bin", "/usr/local/bin", path.join(process.env.HOME ?? "", ".local/bin"), path.join(process.env.HOME ?? "", ".npm-global/bin"), path.join(process.env.HOME ?? "", ".bun/bin")];
  const cur = (process.env.PATH ?? "").split(":");
  process.env.PATH = [...new Set([...extra.filter((p) => fs.existsSync(p)), ...cur])].join(":");
}

async function boot() {
  fixPath();
  fs.mkdirSync(userData, { recursive: true });
  const firstRun = !fs.existsSync(configPath);
  if (firstRun) {
    // Start with a workspace folder that is guaranteed to exist. Users add real project folders in Settings.
    const ws = path.join(userData, "workspace");
    fs.mkdirSync(ws, { recursive: true });
    const sample = YAML.parse(fs.readFileSync(resource("router.yaml"), "utf8"));
    const config = {
      ...sample,
      workdir: { default: ws, allowedRoots: [ws] },
      backends: {
        "claude-code": { ...sample.backends["claude-code"], enabled: false },
        codex: { ...sample.backends.codex, enabled: false },
      },
      models: {}, virtual_models: {}, profiles: {},
    };
    fs.writeFileSync(configPath, YAML.stringify(config), { mode: 0o600 });
  }
  const token = loadAdminToken();
  try {
    gateway = await startGateway({
      configPath, dataDir: path.join(userData, "data"), ephemeralDatabase: freshDevDatabase,
      adminToken: token, dashboardDir: resource("dashboard"),
      adminExtraOrigins: process.env.ROUTER_DEV_URL ? [new URL(process.env.ROUTER_DEV_URL).origin] : [],
    });
    gatewayError = null;
  } catch (e) {
    gatewayError = (e as Error).message;
    dialog.showErrorBox("Agent Router could not start the gateway", `${gatewayError}\n\nIf a port is in use, change server.port in:\n${configPath}`);
  }
  return token;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1360, height: 900, minWidth: 1000, minHeight: 640, show: false,
    titleBarStyle: "default",
    webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true },
  });
  const base = process.env.ROUTER_DEV_URL ?? gateway?.adminUrl ?? "about:blank";
  void win.loadURL(base + (!fs.existsSync(firstRunFlag) ? "#/onboarding" : ""));
  if (!startHidden) win.once("ready-to-show", () => win?.show());
  // Tray-resident: closing the window hides it; the gateway keeps serving.
  win.on("close", (e) => { if (!quitting) { e.preventDefault(); win?.hide(); if (process.platform === "darwin") app.dock?.hide(); } });
  // Only our own origin may load in the window. Everything else opens in the system browser.
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//.test(url)) void shell.openExternal(url); return { action: "deny" }; });
  win.webContents.on("will-navigate", (e, url) => { if (!url.startsWith(base)) { e.preventDefault(); if (/^https?:\/\//.test(url)) void shell.openExternal(url); } });
  win.webContents.on("did-navigate-in-page", (_e, url) => { if (url.includes("#/") && !url.includes("onboarding") && !fs.existsSync(firstRunFlag)) fs.writeFileSync(firstRunFlag, "1"); });
}

function showWindow() {
  if (!win || win.isDestroyed()) return;
  if (process.platform === "darwin") void app.dock?.show();
  win.show(); win.focus();
}

function statusLabel() {
  if (!gateway) return "Gateway: stopped";
  return `Gateway: running · ${gateway.gw.active.size} active`;
}

function buildTray() {
  // 16×16 template glyph with one node branching to two destinations.
  const png = nativeImage.createFromDataURL("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAK0lEQVR4nGNgoCH4j4aHoAHIhpANSDYA3dm4MNk20s4AQk4l6JVhYMAQBgCV1lGvPZ7fXQAAAABJRU5ErkJggg==");
  png.setTemplateImage(true);
  tray = new Tray(png);
  tray.setToolTip("Agent Router");
  const rebuild = () => tray?.setContextMenu(Menu.buildFromTemplate([
    { label: statusLabel(), enabled: false },
    { label: gateway ? `API: ${gateway.apiUrl}/v1` : "API: –", enabled: false },
    { type: "separator" },
    { label: "Open Dashboard", click: showWindow },
    { label: "Copy API base URL", enabled: !!gateway, click: () => { if (gateway) require("electron").clipboard.writeText(`${gateway.apiUrl}/v1`); } },
    { label: "Reveal router.yaml in Finder", click: () => shell.showItemInFolder(configPath) },
    { type: "separator" },
    { label: "Launch at login", type: "checkbox", checked: app.getLoginItemSettings().openAtLogin, click: (i) => app.setLoginItemSettings({ openAtLogin: i.checked }) },
    { type: "separator" },
    { label: "Quit Agent Router", click: () => { quitting = true; app.quit(); } },
  ]));
  rebuild();
  setInterval(rebuild, 3000).unref();
  tray.on("click", showWindow);
}

const lock = app.requestSingleInstanceLock();
if (!lock) app.quit();
else {
  app.on("second-instance", showWindow);
  void app.whenReady().then(async () => {
    const token = await boot();
    ipcMain.on("router:info", (e) => { e.returnValue = { adminToken: token, apiUrl: gateway?.apiUrl ?? "", adminUrl: process.env.ROUTER_DEV_URL ? (gateway?.adminUrl ?? "") : "" }; });
    ipcMain.handle("router:pick-directory", async () => {
      const r = await dialog.showOpenDialog(win!, { properties: ["openDirectory", "createDirectory"] });
      return r.canceled ? null : r.filePaths[0] ?? null;
    });
    ipcMain.handle("router:reveal-config", () => shell.showItemInFolder(configPath));
    ipcMain.handle("router:status", () => ({ running: !!gateway, error: gatewayError, apiUrl: gateway?.apiUrl, configPath }));
    createWindow();
    buildTray();
    if (startHidden && process.platform === "darwin") app.dock?.hide();
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { role: "appMenu" }, { role: "editMenu" }, { role: "viewMenu" }, { role: "windowMenu" },
    ]));
    app.on("activate", showWindow);
  });
  // Stay alive with no windows (tray-resident). Only an explicit Quit stops the gateway.
  app.on("window-all-closed", () => { /* keep running */ });
  app.on("before-quit", (e) => {
    if (quitting && !gateway) return;
    quitting = true;
    if (gateway) { e.preventDefault(); const g = gateway; gateway = null; void g.stop().finally(() => app.quit()); }
  });
}
void crypto;
