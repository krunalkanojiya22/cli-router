#!/usr/bin/env node
import { register } from "node:module";
import { pathToFileURL } from "node:url";
// Run the TypeScript CLI via tsx (workspace packages export TS source).
await import("tsx/esm/api").then(({ register }) => register());
await import(new URL("../src/cli.ts", import.meta.url).href);
