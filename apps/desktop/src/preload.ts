import { contextBridge, ipcRenderer } from "electron";

// The renderer never gets Node. It gets exactly this surface.
const info = ipcRenderer.sendSync("router:info") as { adminToken: string; apiUrl: string; adminUrl: string };
contextBridge.exposeInMainWorld("agentRouter", {
  ...info,
  platform: process.platform,
  pickDirectory: (): Promise<string | null> => ipcRenderer.invoke("router:pick-directory"),
  revealConfig: (): Promise<void> => ipcRenderer.invoke("router:reveal-config"),
  getGatewayStatus: () => ipcRenderer.invoke("router:status"),
});
