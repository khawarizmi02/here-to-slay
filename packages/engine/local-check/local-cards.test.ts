import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { chooseCardSet } from "@here-to-slay/cards";
import { createRoomEngine } from "../src/index.js";
import { expect, it } from "vitest";

/**
 * Loads the private local card set (`packages/cards/local/`, gitignored) the
 * way the client does, and builds an engine from it, so a card mistake or a
 * custom handler given bad params fails here with the card and field named.
 * Skipped in a fresh clone and in CI, where there is no local set.
 */
const dir = join(import.meta.dirname, "../../cards/local");
const files = readdirSync(dir).filter((f) => f.endsWith(".json"));

it.skipIf(files.length === 0)("the local card set loads into an engine", () => {
  const json = Object.fromEntries(files.map((f) => [f, JSON.parse(readFileSync(join(dir, f), "utf8")) as unknown]));
  const set = chooseCardSet(json);
  expect(set.label).toBe("Local cards");
  expect(() => createRoomEngine(set.defs)).not.toThrow();
});
