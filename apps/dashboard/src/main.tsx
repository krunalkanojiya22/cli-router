import "@fontsource-variable/inter";
import "@/styles/globals.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@/app/App";
import { Providers } from "@/app/providers";
import { THEME_STORAGE_KEY } from "@/components/application/theme/theme-toggle";

// Follow the system theme until the user picks one with the toggle.
try {
  const stored = localStorage.getItem(THEME_STORAGE_KEY);
  const dark = stored ? stored === "dark" : window.matchMedia("(prefers-color-scheme: dark)").matches;
  document.documentElement.classList.toggle("dark", dark);
} catch { /* storage blocked: stay light */ }
document.documentElement.style.setProperty("--font-inter", '"Inter Variable"');

createRoot(document.getElementById("root")!).render(<StrictMode><Providers><App /></Providers></StrictMode>);
