/**
 * PURPOSE
 * Vitest configuration for the unit tests (`npm test`). Unit tests never call a live model:
 * model calls go through interfaces (TriagePort, AgentModelPort) that tests replace with fakes.
 */
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: { include: ["src/**/*.test.ts", "evals/**/*.test.ts"], environment: "node" },
});
