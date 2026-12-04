import "@fontsource-variable/inter";
import "@/styles/globals.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@/app/App";
import { Providers } from "@/app/providers";
import { applyTheme, THEME_STORAGE_KEY, type ThemeMode } from "@/components/application/theme/theme-toggle";

// Follow the system theme until the user picks one with the toggle.
const systemTheme = window.matchMedia("(prefers-color-scheme: dark)");
function syncTheme() {
  let theme: ThemeMode = systemTheme.matches ? "dark" : "light";
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === "light" || stored === "dark") theme = stored;
  } catch { /* System theme is available without storage. */ }
  applyTheme(theme, { persist: false });
}
syncTheme();
systemTheme.addEventListener("change", syncTheme);
document.documentElement.style.setProperty("--font-inter", '"Inter Variable"');

createRoot(document.getElementById("root")!).render(<StrictMode><Providers><App /></Providers></StrictMode>);
