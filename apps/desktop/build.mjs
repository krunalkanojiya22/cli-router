import { build } from "esbuild";
const common = { bundle: true, platform: "node", format: "cjs", target: "node20", sourcemap: true, logLevel: "info" };
// better-sqlite3 is native: keep it external so electron-builder rebuilds and unpacks it.
await build({ ...common, entryPoints: ["src/main.ts"], outfile: "dist/main.cjs", external: ["electron", "better-sqlite3"] });
await build({ ...common, entryPoints: ["src/preload.ts"], outfile: "dist/preload.cjs", external: ["electron"] });
