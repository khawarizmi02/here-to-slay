You are implementing GitHub issue #{{ISSUE}} in this repo (khawarizmi02/here-to-slay), unattended. No human will answer questions during this run.

## Steps

1. Read the issue: `gh issue view {{ISSUE}} --json number,title,body,comments`. Its parent is #76 (`gh issue view 76`).
2. Read `CLAUDE.md`, `GLOSSARY.md`, the ADRs in `docs/adr/` that touch the engine, and the parts of `TECHNICAL_DESIGN.md` the issue points at (§0 rule 3, §5.4, §5.5).
3. Find the card(s) in `packages/cards/local/*.json` that name this issue's handler, and read their real wording. That wording decides the details the issue leaves open ("up to" vs "exactly", who chooses, what happens with too few cards).
4. Look at how recent handlers were built, for the pattern to follow: `git log -1 -p --grep "(#112)"` (`pullAgainIfType` and its param check), and `packages/engine/src/handlers.ts` / `stack.ts`.
5. Build it test-first: write a failing test with a **made-up fixture card**, then make it pass. Every player choice is a Decision. If the handler takes `params`, add a check for them to `CUSTOM_HANDLER_PARAMS` in `handlers.ts`. If the handler is in `PENDING_PASSIVE_HANDLERS`, move it to `PASSIVE_HANDLERS`.
6. Document the handler in `TECHNICAL_DESIGN.md` (§5.5 for custom effect handlers, §5.4 for passive handlers), in one or two lines like its neighbours.
7. Verify. Both must pass:
   - `pnpm run ci`
   - `pnpm local-cards` (the real local set still loads into an engine)
8. Commit once, all of it, with `git add <the files you changed>` (never `git add -A` or `git add .`). Use the repo's message style:

   ```
   <Imperative sentence saying what the game can now do> (#{{ISSUE}})

   <What the handler does, 2–5 short lines, in GLOSSARY.md terms.>

   Documented in TECHNICAL_DESIGN.md §5.x; tested with fixture cards only.

   Closes #{{ISSUE}}

   Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
   ```

## When the issue is a passive ability

The real card's passive sits on a placeholder (`"hook": "modifyRollTotal"` with this `handler`) and its handler is listed in `PENDING_PASSIVE_HANDLERS`. Then:

1. **Check the DSL first** (§0 rule 3). If an existing trigger hook (`TRIGGER_HOOKS` in `packages/cards/src/schema.ts`) plus an `effect` and `condition` already say what the card does, write no handler: change the local card's passive to that form, drop the name from `PENDING_PASSIVE_HANDLERS`, and add a fixture test that the DSL passive plays as the card says. The commit for #143 (`git log -1 -p --grep "(#143)"`) is the example.
2. **Otherwise write a passive handler** in `PASSIVE_HANDLERS` (`packages/engine/src/handlers.ts`), moved out of `PENDING_PASSIVE_HANDLERS`. It runs as an effect on the stack, reads its hook's context from `frame.hook` (`HookContext` in `types.ts`: who played a Modifier, whether a roll succeeded, how a hero left, which card was drawn…), may ask Decisions, and pops its frame when done. Then move the local card's passive to the hook it needs (`"hook": "<the hook>", "handler": "<name>"`).
3. Test it like `packages/engine/test/passive-handlers.test.ts`: a fixture card given the passive, never real card data.
4. Editing `packages/cards/local/*.json` is allowed and expected here (the script backs it up first), but it is never committed. `pnpm local-cards` must still pass after your edit.

A passive that is a rule rather than a trigger (something can't be destroyed, rolled or Challenged), or that needs a hook point or turn action that doesn't exist yet, is out of scope: stop with `NEEDS-INFO:`.

## Hard rules

- **This repo is public. Never let real card data out.** No real card name, id, text or number from `packages/cards/local/` in code, tests, fixtures, docs, comments or the commit message. Name things by what they do, never by the card. Never stage anything under `packages/cards/local/`, even after editing it.
- Stay in scope: this one handler (or DSL passive), plus the smallest engine change it needs. Don't change the effect DSL schema, and don't touch other issues' handlers or other local cards.
- Don't push, don't open PRs, don't edit issues or labels. The script around you does that.
- Don't weaken, skip or delete existing tests to get green.

## When you can't finish

Stop **without committing** if any of these is true:
- the real card's wording and the issue disagree, or a rule is ambiguous and the two readings play differently;
- it needs a DSL schema change, or engine work far beyond one handler;
- you can't get `pnpm run ci` and `pnpm local-cards` green.

Then end your final message with one line, starting exactly `NEEDS-INFO:`, followed by the question for the owner or what blocked you. Phrase it without real card names or text (say "the local card naming this handler").

When you did commit, end your final message with one line starting exactly `DONE:` and a one-sentence summary.
