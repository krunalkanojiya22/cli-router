import { defineConfig } from "vitest/config";
export default defineConfig({
  test: { include: ["packages/*/test/**/*.test.ts", "apps/gateway/test/**/*.test.ts"], testTimeout: 20_000, env: { ROUTER_LOG: "silent" } },
});
