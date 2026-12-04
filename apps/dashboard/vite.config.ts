import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
import path from "node:path";

// The dashboard talks only to the admin API. In dev, Vite proxies /admin → the loopback admin port.
export default defineConfig({
  plugins: [react(), tailwind()],
  base: "./", // relative so the Electron renderer can load it from file://
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  server: { port: 5173, proxy: { "/admin": { target: process.env.ROUTER_ADMIN_URL ?? "http://127.0.0.1:8788",  } } },
  build: { outDir: "dist", sourcemap: false },
  test: { environment: "jsdom", setupFiles: ["./src/test/setup.ts"], globals: true, include: ["src/**/*.test.{ts,tsx}"] },
} as never);
