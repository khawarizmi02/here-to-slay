#!/usr/bin/env node
/*
 * Finds real card data in text: reads stdin and prints each name or id of a
 * card in the private local set (packages/cards/local/, gitignored) that
 * appears in it (multi-word names and ids), skipping any the placeholder set shares. Exits 1 on a hit.
 * Used by scripts/agent-loop.sh before anything is pushed or posted.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const termsIn = (dir) => {
  const terms = new Set();
  if (!existsSync(dir)) return terms;
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
    for (const card of JSON.parse(readFileSync(join(dir, file), "utf8"))) {
      // Multi-word names and ids only: a one-word name is often a plain word ("challenge") and would flag every PR.
      if (typeof card.name === "string" && /\s/.test(card.name.trim())) terms.add(card.name.toLowerCase());
      if (typeof card.id === "string" && card.id.includes("_")) terms.add(card.id.toLowerCase());
    }
  }
  return terms;
};

const placeholder = termsIn(join(root, "packages/cards/data"));
const real = [...termsIn(join(root, "packages/cards/local"))].filter((t) => !placeholder.has(t));
const text = readFileSync(0, "utf8").toLowerCase();
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const hits = real.filter((t) => new RegExp(`(^|[^a-z0-9_])${escape(t)}($|[^a-z0-9_])`).test(text));

for (const hit of hits) console.log(hit);
process.exit(hits.length > 0 ? 1 : 0);
