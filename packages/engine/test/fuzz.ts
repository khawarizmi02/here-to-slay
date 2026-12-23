import { placeholderCardDefs } from "@here-to-slay/cards";
import type { ConfigPatch } from "@here-to-slay/protocol";
import { describe, expect, it } from "vitest";
import { createRng, createRoomEngine, nextInt, type Action, type ApplyResult, type CardIndex, type CardInstanceId, type GameState, type RngState } from "../src/index.js";
import { getBlockedActions } from "../src/blocked.js";
import { players } from "./cards.js";

/**
 * A game that hasn't ended after this many actions fails (TECHNICAL_DESIGN.md §13.1). The engine has no draw rule.
 * PASSes don't count: every roll opens a Modifier Window that every player passes, so they grow with the player count, and a window always closes.
 * Random play is slow to win with 6 players, as Mask items keep changing classes: over 10,000 games the longest takes over 9,000 actions.
 */
export const ACTION_CAP = 10_000;

/** The fuzz policy (§13.1): a random legal action, and END_TURN only when nothing else is legal. */
export function fuzzAction(legal: readonly Action[], rng: RngState): [Action, RngState] {
  const others = legal.filter((a) => a.type !== "END_TURN");
  const pool = others.length > 0 ? others : legal;
  const [i, next] = nextInt(pool.length, rng);
  return [pool[i]!, next];
}

/** Every card instance where it is now, one entry per zone it sits in: a card in two zones appears twice. */
function cardsInZones(state: GameState): CardInstanceId[] {
  const cards = [...state.mainDeck, ...state.discardPile, ...state.monsterDeck, ...state.activeMonsters, ...state.leaderPool];
  for (const p of state.players) {
    if (p.leader !== null) cards.push(p.leader);
    cards.push(...p.hand, ...p.slainMonsters);
    for (const hero of p.party) {
      cards.push(hero.instanceId);
      if (hero.equippedItem !== null) cards.push(hero.equippedItem);
    }
  }
  // A Magic card is in no zone while it resolves, nor is a card in limbo behind its Challenge Window: their frames hold them.
  for (const frame of state.stack) {
    if (frame.kind === "magic") cards.push(frame.card);
    // A successful Challenge has already sent the card to the discard pile.
    if (frame.kind === "cardPlay" && !frame.challenged) cards.push(frame.card);
  }
  return cards;
}

/**
 * The §13.1 invariants about a single state. Returns what is wrong, or an
 * empty list. `cardCount` is the number of cards the game started with. The
 * rest of §13.1 is about play, so `fuzzGame` checks it: every legal action is
 * accepted, and the game ends within the action cap.
 */
export function stateViolations(defs: CardIndex, state: GameState, cardCount: number): string[] {
  const problems: string[] = [];

  const instances = Object.keys(state.cards);
  if (instances.length !== cardCount) problems.push(`the game has ${instances.length} cards, not ${cardCount}`);
  const seen = new Map<CardInstanceId, number>();
  for (const card of cardsInZones(state)) seen.set(card, (seen.get(card) ?? 0) + 1);
  for (const card of instances) {
    const n = seen.get(card) ?? 0;
    if (n !== 1) problems.push(`${card} is in ${n} zones`);
  }
  for (const card of seen.keys()) if (!(card in state.cards)) problems.push(`${card} is in a zone but isn't a card of the game`);

  // No upper bound: a gainAP effect can lift a turn's AP past actionPointsPerTurn.
  if (!Number.isInteger(state.actionPoints) || state.actionPoints < 0) {
    problems.push(`actionPoints is ${state.actionPoints}, not a whole number of 0 or more`);
  }

  // A hero has one item slot, so it holds at most one; the zone count above catches an item on two heroes.
  for (const hero of state.players.flatMap((p) => p.party)) {
    const item = hero.equippedItem;
    const type = item === null ? undefined : defs.get(state.cards[item]!)?.type;
    if (item !== null && type !== "item" && type !== "cursedItem") problems.push(`${hero.instanceId} holds ${item}, which isn't an item`);
  }

  if (state.winner !== null && state.phase.kind !== "gameOver") problems.push(`${state.winner} won but the phase is ${state.phase.kind}`);
  if (state.phase.kind === "gameOver" && state.winner === null) problems.push("the game is over with no winner");
  return problems;
}

/** The card, monster or hero a turn action is about, as a blocked action's `subject`. */
function subjectOf(action: Action): string | undefined {
  if ("card" in action) return action.card;
  if ("monster" in action) return action.monster;
  if ("hero" in action) return action.hero;
  return undefined;
}

/**
 * The ADR-0004 invariants about `player`'s blocked actions: none is also
 * legal, and only the player with turn actions to take has any.
 */
export function blockedViolations(defs: CardIndex, state: GameState, player: string, legal: readonly Action[]): string[] {
  const blocked = getBlockedActions(defs, state, player);
  if (blocked.length === 0) return [];
  if (!legal.some((a) => a.type === "END_TURN")) return [`${player} has blocked actions but no turn actions`];
  const offered = new Set(legal.map((a) => `${a.type} ${subjectOf(a) ?? ""}`));
  return blocked.filter((b) => offered.has(`${b.type} ${b.subject ?? ""}`)).map((b) => `${b.type} ${b.subject ?? ""} is both legal and blocked for ${player}`);
}

export interface FuzzResult {
  seed: string;
  /** Every action played, PASSes included. */
  actions: number;
  /** The actions that count toward the cap: all but PASSes. */
  counted: number;
  /** The Challenges and Modifiers played. */
  responses: number;
  state: GameState;
  /** Why the game failed, naming its seed; null when it reached a win with every invariant holding. */
  failure: string | null;
}

const FUZZ_DEFS: CardIndex = new Map(placeholderCardDefs.map((d) => [d.id, d]));
const engine = createRoomEngine(placeholderCardDefs);

/**
 * Plays one seeded game of the placeholder set with the fuzz policy for
 * everyone, checking every §13.1 invariant after every action: each player's
 * every legal action is applied, and the one the policy picks is played. A
 * game still going after `cap` actions, not counting PASSes, fails.
 */
export function fuzzGame(seed: string, playerCount: number, config: ConfigPatch = {}, cap = ACTION_CAP): FuzzResult {
  let state = engine.createGame({ players: players(playerCount), seed, config });
  const cardCount = Object.keys(state.cards).length;
  let rng = createRng(`fuzz-policy:${seed}`);
  let actions = 0;
  let counted = 0;
  let responses = 0;
  const fail = (why: string): FuzzResult => ({ seed, actions, counted, responses, state, failure: `seed "${seed}", after ${actions} actions: ${why}` });

  try {
    for (let last: Action | null = null; ; actions++) {
      const problems = stateViolations(FUZZ_DEFS, state, cardCount);
      if (problems.length > 0) return fail(`${last ? `after ${JSON.stringify(last)}: ` : ""}${problems.join("; ")}`);

      const results = new Map<Action, ApplyResult>();
      for (const p of state.players) {
        const legal = engine.getLegalActions(state, p.id);
        const blocked = blockedViolations(FUZZ_DEFS, state, p.id, legal);
        if (blocked.length > 0) return fail(blocked.join("; "));
        for (const action of legal) {
          const r = engine.applyAction(state, action);
          if (!r.ok) return fail(`legal ${JSON.stringify(action)} was rejected: ${r.error}`);
          results.set(action, r);
        }
      }

      if (state.phase.kind === "gameOver") return { seed, actions, counted, responses, state, failure: null };
      if (counted >= cap) return fail(`no winner within ${cap} actions, not counting PASSes`);
      // Outside a Response Window, one player at a time has something to do; in one, everyone it waits on may respond.
      const legal = [...results.keys()];
      const actors = new Set(legal.map((a) => a.player));
      if (actors.size === 0) return fail("nobody has a legal action");
      const responding = [...actors].every((p) => legal.some((a) => a.player === p && a.type === "PASS"));
      if (actors.size > 1 && !responding) return fail(`${[...actors].join(", ")} all have legal actions at once`);
      [last, rng] = fuzzAction(legal, rng);
      if (last.type !== "PASS") counted++;
      if (last.type === "PLAY_CHALLENGE" || last.type === "PLAY_MODIFIER") responses++;
      state = results.get(last)!.state;
    }
  } catch (error) {
    return fail(`the engine threw: ${error instanceof Error ? error.stack : String(error)}`);
  }
}

/** M3 acceptance (§14): this many seeded games, every one ending in a win with every invariant holding. */
export const FUZZ_GAMES = 10_000;
/** The games are split over this many test files, fuzz-games-1 to -N, so the test runner plays them in parallel. Change both together. */
export const FUZZ_SHARDS = 8;

/**
 * The rules game `i` is played under: rule flags drawn from its own seed, so
 * the invariants are checked away from the defaults too. The discard pile is
 * always reshuffled: without that, once the deck and every hand run dry,
 * players can only end their turns and the game never ends.
 */
export function fuzzConfig(i: number): ConfigPatch {
  let rng = createRng(`fuzz-config:${i}`);
  const pick = <T>(options: readonly T[]): T => {
    let n: number;
    [n, rng] = nextInt(options.length, rng);
    return options[n]!;
  };
  return {
    leaderSelection: pick(["random", "draft"] as const),
    firstPlayerMethod: pick(["roll", "random", "firstSeat"] as const),
    winCheckTiming: pick(["immediate", "endOfAction", "startOfTurn"] as const),
    drawAtStartOfTurn: pick([false, true]),
    freeRollOnHeroPlay: pick([true, false]),
    rollFlagFollowsHero: pick([true, false]),
    itemFollowsStolenHero: pick([true, false]),
    leaderCountsForRequirements: pick([true, false]),
    // More than one Challenge per play is left to the unit tests: random play then Challenges so much that some games crawl past the action cap.
    maxChallengesPerPlay: pick([1, 0]),
    challengeTieWinner: pick(["challenger", "challenged", "reroll"] as const),
  };
}

/** Defines the test for shard `shard` of the fuzz games: every seed `fuzz-<i>` with `i % FUZZ_SHARDS === shard`. */
export function describeFuzzShard(shard: number): void {
  if (!Number.isInteger(shard) || shard < 0 || shard >= FUZZ_SHARDS) throw new Error(`There is no fuzz shard ${shard} of ${FUZZ_SHARDS}`);
  const seeds = Array.from({ length: FUZZ_GAMES }, (_, i) => i).filter((i) => i % FUZZ_SHARDS === shard);
  describe(`fuzz games, shard ${shard + 1} of ${FUZZ_SHARDS}`, () => {
    it(`${seeds.length} seeded games of 2–6 players each end in a win within ${ACTION_CAP} actions, every invariant holding`, { timeout: 600_000 }, () => {
      const failures: string[] = [];
      const reasons = new Set<string>();
      let responses = 0;
      for (const i of seeds) {
        // Every player count in every shard.
        const result = fuzzGame(`fuzz-${i}`, 2 + (Math.floor(i / FUZZ_SHARDS) % 5), fuzzConfig(i));
        if (result.failure !== null) failures.push(result.failure);
        else reasons.add(result.state.winReason!);
        responses += result.responses;
      }
      expect(failures).toEqual([]);
      // The policy picks Challenges and Modifiers like any other legal action, so the Response Windows were played through, not just passed.
      expect(responses).toBeGreaterThan(0);
      // Random play reaches both kinds of win, so neither went untested.
      expect([...reasons].sort()).toEqual(["classes", "monsters"]);
    });
  });
}
