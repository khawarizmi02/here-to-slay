import { defineConfig } from "vitest/config";

/** Checks the private local card set loads (packages/engine/local-check/local-cards.test.ts). Not part of `pnpm test`: CI has no local set. */
export default defineConfig({
  test: { include: ["packages/engine/local-check/local-cards.test.ts"] },
});
