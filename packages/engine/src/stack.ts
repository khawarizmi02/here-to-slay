import { challengeDuelStep, challengeRolled } from "./challenges.js";
import type { CardFilter, CardType, Effect, HeroFilter, PassiveAbility, PlayerFilter, PlayerRef } from "@here-to-slay/cards";
import { decisionOptions, openDecision, type DecisionResolver } from "./decisions.js";
import { DESTROY_A_HERO, passiveHandler, REVEAL_THEN } from "./handlers.js";
import { effectSealed, heroDef, playableHeroes, rollableHeroes, startHeroRoll } from "./heroes.js";
import { closeModifierWindow, pushModifierWindow } from "./modifiers.js";
import { monsterAttackOutcome, monsterDef, pushPenalty, slayMonster } from "./monsters.js";
import { discardHero, heroesMatching, moveHero, stealHero, unprotected, type OwnedHero } from "./party.js";
import { cardPlayStep, playableItems, playableMagic, pushCardPlay } from "./plays.js";
import { actionCost, passiveSourcesAt, rollBonus, type HookContext } from "./passives.js";
import { fromPlayer, playerState } from "./players.js";
import { nextInt, rollD6, shuffle } from "./rng.js";
import { heroClass } from "./selectors.js";
import { discardFromHand, drawCards, reshuffleDiscardPile, turnStep } from "./turns.js";
import { checkWin } from "./wins.js";
import { openWindow } from "./windows.js";
import {
  ACCEPT,
  DECLINE,
  type CardIndex,
  type CardInstanceId,
  type ChallengeableAction,
  type EffectFrame,
  type FreeRollFrame,
  type GameEvent,
  type GameState,
  type MagicFrame,
  type PendingDecision,
  type PlayerId,
  type ProtectAgainst,
  type RollFrame,
} from "./types.js";

/**
 * The resumable effect interpreter (TECHNICAL_DESIGN.md §6.5 Option A).
 * Steps the frame on top of the stack until the stack is empty, a Decision
 * is pending, a Response Window waits on responses, or the game is over. Each step is atomic: under
 * `winCheckTiming: "immediate"` the game can end after any of them.
 * While anything is on the stack the phase is "resolving".
 */
export function runStack(defs: CardIndex, state: GameState, events: GameEvent[]): void {
  // Whatever pushed onto the stack may itself have changed the state, as a hero entering a party does.
  if (state.config.winCheckTiming === "immediate") checkWin(defs, state, events);
  while (state.stack.length > 0 && state.pendingDecision === null && state.phase.kind !== "gameOver" && openWindow(state) === undefined) {
    if (state.phase.kind === "action") state.phase = { kind: "resolving" };
    step(defs, state, events);
    if (state.config.winCheckTiming === "immediate") checkWin(defs, state, events);
  }
  if (state.stack.length === 0 && state.phase.kind === "resolving") state.phase = { kind: "action" };
}

/** Hands a Decision's answer to the frame that asked it; `runStack` carries on from there. */
export const stackAnswered: DecisionResolver = (_defs, state, _decision, choice) => {
  const frame = state.stack.at(-1);
  if (frame === undefined || !("awaiting" in frame) || frame.awaiting === null) throw new Error("No frame is waiting on a Decision");
  frame.bindings[frame.awaiting] = choice;
  frame.awaiting = null;
};

function step(defs: CardIndex, state: GameState, events: GameEvent[]): void {
  const frame = state.stack.at(-1)!;
  switch (frame.kind) {
    case "freeRoll":
      return freeRoll(defs, state, frame, events);
    case "roll":
      return roll(defs, state, frame, events);
    case "effect":
      return effectStep(defs, state, frame, events);
    case "magic":
      return magic(defs, state, frame, events);
    case "turn":
      return turnStep(defs, state, frame, events);
    case "cardPlay":
      return cardPlayStep(defs, state, frame, events);
    case "challengeWindow":
      // Stepped only once nobody is waited on: it closes.
      state.stack.pop();
      return;
    case "modifierWindow":
      // Likewise, handing the final totals to the frame below.
      return closeModifierWindow(state);
    case "challengeDuel":
      return challengeDuelStep(defs, state, frame, events);
  }
}

/**
 * Pushes `player`'s passives at a trigger hook (§5.4), each run as an effect
 * whose controller is `player` and whose source is the card granting it. A
 * passive with a handler runs it as a custom effect that keeps `ctx` as its `hook`.
 * The first passive ends up on top, so it runs first.
 */
export function pushTriggers(
  defs: CardIndex,
  state: GameState,
  player: PlayerId,
  hook: PassiveAbility["hook"],
  ctx: HookContext = {},
): void {
  const found = passiveSourcesAt(defs, state, player, hook, ctx);
  for (const { passive, source } of found.reverse()) {
    if (passive.handler !== undefined) state.stack.push({ ...effectFrame({ op: "custom", handler: passive.handler }, player, player, source), hook: ctx });
    else if (passive.effect !== undefined) state.stack.push(effectFrame(passive.effect, player, player, source));
  }
}

/** Runs a Magic card's effect, then sends the card to the discard pile. */
function magic(defs: CardIndex, state: GameState, frame: MagicFrame, events: GameEvent[]): void {
  if (!frame.started) {
    frame.started = true;
    const def = defs.get(state.cards[frame.card]!);
    if (def?.type !== "magic") throw new Error(`${frame.card} is not a Magic card`);
    state.stack.push(effectFrame(def.effect, frame.player, frame.player, frame.card));
    return;
  }
  state.stack.pop();
  state.discardPile.push(frame.card);
  events.push({ type: "MAGIC_DISCARDED", player: frame.player, card: { id: frame.card, def: state.cards[frame.card]! } });
}

/**
 * Asks `spec.player` one pick for `frame`, stored as `frame.bindings[key]`.
 * A Decision with one option or none resolves straight away (§6.4), so the
 * caller returns either way and is stepped again.
 */
export function ask(
  defs: CardIndex,
  state: GameState,
  frame: EffectFrame | FreeRollFrame,
  key: string,
  spec: Omit<PendingDecision, "id" | "resume">,
  events: GameEvent[],
): void {
  frame.awaiting = key;
  openDecision(defs, state, { ...spec, resume: "stack" }, events, stackAnswered);
}

/** The options of a "you may" Decision: Decline always comes first (§6.4). */
const YOU_MAY = [
  { id: DECLINE, label: "Decline" },
  { id: ACCEPT, label: "Accept" },
];

function freeRoll(defs: CardIndex, state: GameState, frame: FreeRollFrame, events: GameEvent[]): void {
  // An onHeroEnterParty passive may have had a Cursed Item put on it already.
  if (effectSealed(defs, state, frame.player, frame.hero)) {
    state.stack.pop();
    return;
  }
  if (!("roll" in frame.bindings)) {
    const name = heroDef(defs, state, frame.hero)!.name;
    ask(defs, state, frame, "roll", { player: frame.player, kind: "confirmOptional", prompt: `Roll for ${name}'s effect?`, options: YOU_MAY, discard: false }, events);
    return;
  }
  state.stack.pop();
  const stillThere = playerState(state, frame.player).party.some((h) => h.instanceId === frame.hero && !h.rolledThisTurn);
  if (frame.bindings.roll === ACCEPT && stillThere) startHeroRoll(state, frame.player, frame.hero);
}

/**
 * Runs the roller's beforeRoll passives, then rolls 2d6 and adds passive
 * bonuses. A Challenge roll's total goes to its duel, which opens the
 * Modifier Window on both rolls. A hero or monster roll opens its own window,
 * and once it closes settles at the final total: a hero roll's success puts
 * the hero's effect on the stack, and a monster attack slays, applies the
 * penalty or does nothing. The roller's afterRoll passives go on top, so they run first.
 */
function roll(defs: CardIndex, state: GameState, frame: RollFrame, events: GameEvent[]): void {
  // A monster attack is the whole party's roll, so every item on it counts.
  const ctx: HookContext =
    frame.rollKind === "heroEffect"
      ? { rollKind: frame.rollKind, heroClass: heroClass(defs, state, frame.hero), hero: frame.hero }
      : frame.rollKind === "challenge"
        ? { rollKind: frame.rollKind, side: frame.side }
        : { rollKind: frame.rollKind };
  // A Challenge roll counts the roller's leader and monster bonuses (§7.3: any roll does), but no item's (§5.4).
  if (frame.stage === "beforeRoll") {
    frame.stage = "dice";
    pushTriggers(defs, state, frame.roller, "beforeRoll", ctx);
    return;
  }
  if (frame.stage === "dice") {
    let a: number;
    let b: number;
    [a, state.rng] = rollD6(state.rng);
    [b, state.rng] = rollD6(state.rng);
    const bonus = rollBonus(defs, state, frame.roller, ctx);
    const total = a + b + bonus;
    const rolled = { type: "DICE_ROLLED" as const, roll: frame.rollId, player: frame.roller, dice: [a, b] as [number, number], bonus, total };
    if (frame.rollKind === "challenge") {
      state.stack.pop();
      events.push({ ...rolled, rollKind: "challenge", side: frame.side, target: { id: frame.target, def: state.cards[frame.target]! } });
      challengeRolled(state, frame.side, frame.rollId, total);
      pushTriggers(defs, state, frame.roller, "afterRoll", ctx);
      return;
    }
    if (frame.rollKind === "heroEffect") events.push({ ...rolled, rollKind: "heroEffect", hero: { id: frame.hero, def: state.cards[frame.hero]! } });
    else events.push({ ...rolled, rollKind: "monsterAttack", monster: { id: frame.monster, def: state.cards[frame.monster]! } });
    frame.stage = "settle";
    const at = { roll: frame.rollId, player: frame.roller, total };
    if (frame.rollKind === "heroEffect") {
      const needs = heroDef(defs, state, frame.hero)!.rollRequirement;
      pushModifierWindow(state, [{ ...at, rollKind: "heroEffect", hero: { id: frame.hero, def: state.cards[frame.hero]! }, needs }]);
    } else {
      const { slayAt, defeatAt } = monsterDef(defs, state, frame.monster)!;
      pushModifierWindow(state, [{ ...at, rollKind: "monsterAttack", monster: { id: frame.monster, def: state.cards[frame.monster]! }, needs: slayAt, defeatAt }]);
    }
    return;
  }
  state.stack.pop();
  const total = frame.total!;
  const settled = { type: "ROLL_RESOLVED" as const, roll: frame.rollId, player: frame.roller, total };
  if (frame.rollKind === "heroEffect") {
    const def = heroDef(defs, state, frame.hero)!;
    const succeeded = total >= def.rollRequirement;
    events.push({ ...settled, rollKind: "heroEffect", hero: { id: frame.hero, def: def.id }, succeeded });
    if (succeeded) state.stack.push(effectFrame(def.effect, frame.roller, frame.roller, frame.hero));
    pushTriggers(defs, state, frame.roller, "afterRoll", { ...ctx, succeeded });
    return;
  }
  if (frame.rollKind === "monsterAttack") {
    const def = monsterDef(defs, state, frame.monster)!;
    const outcome = monsterAttackOutcome(def, total);
    events.push({ ...settled, rollKind: "monsterAttack", monster: { id: frame.monster, def: def.id }, outcome });
    if (outcome === "slain") slayMonster(defs, state, frame.roller, frame.monster, events);
    if (outcome === "defeated") pushPenalty(defs, state, frame.roller, frame.monster);
  }
  pushTriggers(defs, state, frame.roller, "afterRoll", ctx);
}

export function effectFrame(effect: Effect, controller: PlayerId, self: PlayerId, source: CardInstanceId): EffectFrame {
  return { kind: "effect", effect, pc: 0, controller, self, players: null, bindings: {}, awaiting: null, source };
}

/** Replaces `frame` on top of the stack with `effect`, run with the same controller and `self`. */
function become(state: GameState, frame: EffectFrame, effect: Effect): void {
  state.stack.pop();
  state.stack.push(effectFrame(effect, frame.controller, frame.self, frame.source));
}

function effectStep(defs: CardIndex, state: GameState, frame: EffectFrame, events: GameEvent[]): void {
  const effect = frame.effect;
  switch (effect.op) {
    case "sequence": {
      const next = effect.steps[frame.pc++];
      if (next === undefined) state.stack.pop();
      else state.stack.push(effectFrame(next, frame.controller, frame.self, frame.source));
      return;
    }
    case "choice": {
      const chooser = playerRef(defs, state, frame, "chooser", effect.chooser, "Choose who decides", events);
      if (chooser === undefined) return;
      if (chooser === null) {
        state.stack.pop();
        return;
      }
      if (!("option" in frame.bindings)) {
        const options = effect.options.map((o, i) => ({ id: String(i), label: o.label }));
        ask(defs, state, frame, "option", { player: chooser, kind: "chooseOption", prompt: `${sourceName(defs, state, frame)}: choose one`, options, discard: false }, events);
        return;
      }
      const chosen = effect.options[Number(frame.bindings.option)];
      if (chosen === undefined) state.stack.pop();
      else become(state, frame, chosen.effect);
      return;
    }
    case "optional": {
      const chooser = playerRef(defs, state, frame, "chooser", effect.chooser, "Choose who decides", events);
      if (chooser === undefined) return;
      if (chooser === null) {
        state.stack.pop();
        return;
      }
      if (!("accept" in frame.bindings)) {
        const prompt = `${sourceName(defs, state, frame)}: you may do this`;
        ask(defs, state, frame, "accept", { player: chooser, kind: "confirmOptional", prompt, options: YOU_MAY, discard: false, effect: effect.effect }, events);
        return;
      }
      if (frame.bindings.accept === ACCEPT) become(state, frame, effect.effect);
      else state.stack.pop();
      return;
    }
    case "forEach": {
      // Each player in turn order after the controller (§6.4), with `self` bound to them in turn.
      const [me, ...after] = fromPlayer(state, frame.self);
      frame.players ??= [...after, me!].filter((id) => matchesFilter(state, frame.self, id, effect.players));
      const next = frame.players[frame.pc++];
      if (next === undefined) state.stack.pop();
      else state.stack.push(effectFrame(effect.effect, frame.controller, next, frame.source));
      return;
    }
    case "draw": {
      const who = playerRef(defs, state, frame, "who", effect.who, `Choose a player to draw ${cards(effect.amount)}`, events);
      if (who === undefined) return;
      state.stack.pop();
      if (who !== null) drawCards(defs, state, who, effect.amount, events);
      return;
    }
    case "discard":
      return discardStep(defs, state, frame, effect, events);
    case "steal": {
      // Only players with a hero that fits, and never the stealer.
      const fits = unprotected(defs, state, heroesMatching(defs, state, frame.self, effect.target), "steal").filter((c) => c.owner !== frame.self);
      const hasFit = (id: PlayerId) => fits.some((c) => c.owner === id);
      const from = playerRef(defs, state, frame, "from", effect.from, "Choose a player to steal a hero from", events, hasFit);
      if (from === undefined) return;
      const candidates = fits.filter((c) => c.owner === from);
      const picked = pickHero(defs, state, frame, "hero", chooserOf(frame, effect.target), candidates, "Choose a hero to steal", events);
      if (picked === undefined) return;
      state.stack.pop();
      if (picked !== null) stealHero(defs, state, frame.self, picked.owner, picked.hero, events);
      return;
    }
    case "destroy":
      return destroyStep(defs, state, frame, effect.target, false, events);
    case "sacrifice":
      return sacrificeStep(defs, state, frame, effect, events);
    case "pull":
      return pullStep(defs, state, frame, effect, events);
    case "custom":
      if (effect.handler === "rollHero") return rollHeroStep(defs, state, frame, events);
      if (effect.handler === "pullAgainIfType") return pullAgainIfTypeStep(defs, state, frame, effect.params, events);
      if (effect.handler === "destroyKeepItem") return destroyStep(defs, state, frame, ANOTHER_PLAYERS_HERO, true, events);
      if (effect.handler === "stealThenPullSamePlayer") return stealThenPullSamePlayerStep(defs, state, frame, events);
      if (effect.handler === "stealThenRollIt") return stealThenRollItStep(defs, state, frame, events);
      if (effect.handler === "stealAndSwapSelf") return stealAndSwapSelfStep(defs, state, frame, events);
      if (effect.handler === "pullThenVictimMayDraw") return pullThenVictimMayDrawStep(defs, state, frame, effect.params!.count as number, events);
      if (effect.handler === "pullThenDiscardOneOfThem") return pullThenDiscardOneOfThemStep(defs, state, frame, effect.params!.count as number, events);
      if (effect.handler === "eachOtherDiscardsTakeOne") return eachOtherDiscardsTakeOneStep(defs, state, frame, events);
      if (effect.handler === "eachOtherGivesCard") return eachOtherGivesCardStep(defs, state, frame, events);
      if (effect.handler === "drawRevealThen") return drawRevealThenStep(defs, state, frame, effect.params ?? {}, events);
      if (effect.handler === "discardUpToThenDestroyEach") return discardUpToThenDestroyEachStep(defs, state, frame, effect.params ?? {}, events);
      if (effect.handler === "eachOtherWithClass") return eachOtherWithClassStep(defs, state, frame, effect.params ?? {}, events);
      if (effect.handler === "lookTopTakeOne") return lookTopTakeOneStep(defs, state, frame, effect.params ?? {}, events);
      if (effect.handler === "drawPlayIfType") return drawPlayIfTypeStep(defs, state, frame, effect.params ?? {}, events);
      if (effect.handler === "pullPlayIfType") return pullPlayIfTypeStep(defs, state, frame, effect.params ?? {}, events);
      if (effect.handler === "lookAtHandTakeOne") return lookAtHandTakeOneStep(defs, state, frame, events);
      if (effect.handler === "returnCursedItem") return returnCursedItemStep(defs, state, frame, events);
      if (effect.handler === "protectParty") {
        // Until `self`'s next turn starts, the heroes in their party can't be hit by `params.against`. No Decision.
        state.stack.pop();
        const against = effect.params!.against as ProtectAgainst;
        const protectedFrom = playerState(state, frame.self).protectedFrom;
        if (!protectedFrom.includes(against)) protectedFrom.push(against);
        return;
      }
      if (effect.handler === "cannotBeChallenged") {
        // For the rest of the turn, cards `self` plays open no Challenge Window. No Decision.
        state.stack.pop();
        playerState(state, frame.self).unchallengeable = true;
        return;
      }
      if (effect.handler === "rollBonusThisTurn") {
        // For the rest of the turn, every roll `self` makes adds `params.value`; several stack. No Decision.
        state.stack.pop();
        playerState(state, frame.self).rollBonusThisTurn += effect.params!.value as number;
        return;
      }
      if (effect.handler === "drawUntilHandSize") {
        // `self` draws until their hand holds `params.size` cards; nothing if it already does.
        state.stack.pop();
        const short = (effect.params!.size as number) - playerState(state, frame.self).hand.length;
        if (short > 0) drawCards(defs, state, frame.self, short, events);
        return;
      }
      if (effect.handler === "doNothing") {
        // A hero whose effect does nothing at all. No Decision, no event.
        state.stack.pop();
        return;
      }
      // A passive's handler, checked as the cards loaded.
      if (frame.hook !== undefined) return passiveHandler(effect.handler)(defs, state, frame, events);
      // Any other handler the engine doesn't know does nothing (§5.5).
      state.stack.pop();
      return;
    case "searchDiscard":
      return searchStep(defs, state, frame, effect, "discardPile", events);
    case "searchDeck":
      return searchStep(defs, state, frame, effect, "mainDeck", events);
    case "playFromHand":
      return playFromHandStep(defs, state, frame, effect, events);
    case "lookAtHand": {
      const viewer = playerRef(defs, state, frame, "viewer", effect.viewer, "Choose a player to look at a hand", events);
      if (viewer === undefined) return;
      const target = playerRef(defs, state, frame, "target", effect.target, "Choose a player whose hand to look at", events);
      if (target === undefined) return;
      state.stack.pop();
      if (viewer === null || target === null || viewer === target) return;
      const seen = playerState(state, target).hand.map((id) => ({ id, def: state.cards[id]! }));
      events.push({ type: "HAND_SEEN", player: viewer, target, cards: seen });
      return;
    }
    case "tradeHands": {
      const a = playerRef(defs, state, frame, "a", effect.a, "Choose a player to trade hands", events);
      if (a === undefined) return;
      const b = playerRef(defs, state, frame, "b", effect.b, "Choose a player to trade hands with", events);
      if (b === undefined) return;
      state.stack.pop();
      if (a === null || b === null || a === b) return;
      const pa = playerState(state, a);
      const pb = playerState(state, b);
      [pa.hand, pb.hand] = [pb.hand, pa.hand];
      events.push({ type: "HANDS_TRADED", a, b });
      return;
    }
    case "gainAP":
      state.stack.pop();
      // Only the active player has action points; on anyone else's effect it does nothing.
      if (frame.self === state.activePlayer) {
        state.actionPoints += effect.amount;
        events.push({ type: "ACTION_POINTS_GAINED", player: frame.self, amount: effect.amount });
      }
      return;
    default:
      // The other ops arrive with the cards that need them.
      state.stack.pop();
      return;
  }
}

/** Who picks the hero a HeroFilter targets: `frame.self`, or the hero's owner. */
function chooserOf(frame: EffectFrame, target: HeroFilter): PlayerId | "owner" {
  return target.chosenBy === "self" ? frame.self : "owner";
}

/**
 * One hero from `candidates`, stored as `frame.bindings[key]`, picked by
 * `chooser`. With "owner", the hero's owner picks, after `frame.self` picks
 * whose hero it is if several players own one. Undefined while a Decision
 * is being asked; null when there is no candidate.
 */
function pickHero(
  defs: CardIndex,
  state: GameState,
  frame: EffectFrame,
  key: string,
  chooser: PlayerId | "owner",
  candidates: OwnedHero[],
  prompt: string,
  events: GameEvent[],
): OwnedHero | null | undefined {
  if (key in frame.bindings) return candidates.find((c) => c.hero === frame.bindings[key]) ?? null;
  if (candidates.length === 0) return null;
  let options = candidates;
  if (chooser === "owner") {
    const ownerKey = `${key}Owner`;
    if (!(ownerKey in frame.bindings)) {
      const owners = [...new Set(candidates.map((c) => c.owner))];
      const ownerPrompt = `${sourceName(defs, state, frame)}: choose whose hero`;
      ask(defs, state, frame, ownerKey, { player: frame.self, kind: "choosePlayer", prompt: ownerPrompt, options: decisionOptions(state, { players: owners }), discard: false }, events);
      return undefined;
    }
    const owner = frame.bindings[ownerKey]!;
    chooser = owner;
    options = candidates.filter((c) => c.owner === owner);
  }
  // Giving up one of your own heroes is a discard Decision (§6.4).
  const discard = options.every((c) => c.owner === chooser);
  ask(defs, state, frame, key, { player: chooser, kind: "chooseHero", prompt, options: decisionOptions(state, { cards: options.map((c) => c.hero) }), discard }, events);
  return undefined;
}

/**
 * The custom handler "rollHero": `self` rolls for one of their heroes that
 * hasn't rolled this turn, picked as a Decision if there are several, and
 * nothing happens if there is none. The roll is nested in the effect, so it
 * opens its own Modifier Window and settles before the effect goes on.
 */
function rollHeroStep(defs: CardIndex, state: GameState, frame: EffectFrame, events: GameEvent[]): void {
  const heroes = rollableHeroes(defs, state, frame.self);
  if (!("hero" in frame.bindings)) {
    if (heroes.length === 0) {
      state.stack.pop();
      return;
    }
    const prompt = `${sourceName(defs, state, frame)}: choose a hero to roll for`;
    ask(defs, state, frame, "hero", { player: frame.self, kind: "chooseHero", prompt, options: decisionOptions(state, { cards: heroes }), discard: false }, events);
    return;
  }
  state.stack.pop();
  const hero = frame.bindings.hero;
  if (hero != null && heroes.includes(hero)) startHeroRoll(state, frame.self, hero);
}

/**
 * `who` sacrifices `amount` of their heroes, or all of them if they have
 * fewer: one Decision per hero. A hero picked but still there, saved by its
 * item (`discardItemInsteadOfHero`, §5.4), has paid and isn't picked again.
 */
function sacrificeStep(defs: CardIndex, state: GameState, frame: EffectFrame, effect: Extract<Effect, { op: "sacrifice" }>, events: GameEvent[]): void {
  const who = playerRef(defs, state, frame, "who", effect.who, `Choose a player to sacrifice ${heroes(effect.amount)}`, events);
  if (who === undefined) return;
  const paid = Array.from({ length: frame.pc }, (_, i) => frame.bindings[`hero${i}`]);
  const own = who === null ? [] : heroesMatching(defs, state, who, { owner: "self" }).filter((h) => !paid.includes(h.hero));
  const left = Math.min(effect.amount - frame.pc, own.length);
  if (left <= 0) {
    state.stack.pop();
    return;
  }
  const prompt = `Choose a hero to sacrifice (${frame.pc + 1} of ${frame.pc + left})`;
  const picked = pickHero(defs, state, frame, `hero${frame.pc}`, who!, own, prompt, events);
  if (picked === undefined) return;
  if (picked === null) {
    state.stack.pop();
    return;
  }
  discardHero(defs, state, "HERO_SACRIFICED", who!, picked.owner, picked.hero, events);
  frame.pc++;
}

/**
 * The controller takes `amount` cards from `from`'s hand, or all of it if it
 * has fewer, each picked at random with the engine's RNG and no Decision (§9).
 */
function pullStep(defs: CardIndex, state: GameState, frame: EffectFrame, effect: Extract<Effect, { op: "pull" }>, events: GameEvent[]): void {
  const from = playerRef(defs, state, frame, "from", effect.from, `Choose a player to pull ${cards(effect.amount)} from`, events);
  if (from === undefined) return;
  const theirs = from === null || from === frame.self ? [] : playerState(state, from).hand;
  if (frame.pc >= effect.amount || theirs.length === 0) {
    state.stack.pop();
    return;
  }
  pullOne(state, frame.self, from!, events);
  frame.pc++;
}

/** `player` takes one card at random from `from`'s hand, which must have one; the card taken. */
function pullOne(state: GameState, player: PlayerId, from: PlayerId, events: GameEvent[]): CardInstanceId {
  const theirs = playerState(state, from).hand;
  let i: number;
  [i, state.rng] = nextInt(theirs.length, state.rng);
  const card = theirs.splice(i, 1)[0]!;
  playerState(state, player).hand.push(card);
  events.push({ type: "CARD_PULLED", player, from, card: { id: card, def: state.cards[card]! } });
  return card;
}

/**
 * The custom handler "pullAgainIfType": the controller pulls a card at
 * random from another player's hand, picked as a Decision, and if it is of
 * the type `params.cardType` names, a second one from the same player.
 */
function pullAgainIfTypeStep(defs: CardIndex, state: GameState, frame: EffectFrame, params: Record<string, unknown> | undefined, events: GameEvent[]): void {
  const from = playerRef(defs, state, frame, "from", { choose: "otherWithCards" }, "Choose a player to pull a card from", events);
  if (from === undefined) return;
  const theirs = from === null ? [] : playerState(state, from).hand;
  // At most two pulls: the first always, the second only if the first card is of the named type.
  const firstPulled = frame.bindings.firstPulled;
  const pullNext = frame.pc === 0 || (frame.pc === 1 && firstPulled != null && defs.get(state.cards[firstPulled]!)?.type === params?.cardType);
  if (!pullNext || theirs.length === 0) {
    state.stack.pop();
    return;
  }
  const card = pullOne(state, frame.self, from!, events);
  if (frame.pc === 0) frame.bindings.firstPulled = card;
  frame.pc++;
}

/**
 * The custom handler "lookAtHandTakeOne": the controller picks another
 * player with cards as a Decision, sees their hand (HAND_SEEN), and takes a
 * card of their choice from it, a second Decision.
 */
function lookAtHandTakeOneStep(defs: CardIndex, state: GameState, frame: EffectFrame, events: GameEvent[]): void {
  const from = playerRef(defs, state, frame, "from", { choose: "otherWithCards" }, "Choose a player whose hand to look at", events);
  if (from === undefined) return;
  if (from === null) {
    state.stack.pop();
    return;
  }
  const theirs = playerState(state, from).hand;
  if (!("take" in frame.bindings)) {
    if (frame.pc === 0) {
      frame.pc = 1;
      events.push({ type: "HAND_SEEN", player: frame.self, target: from, cards: theirs.map((id) => ({ id, def: state.cards[id]! })) });
    }
    const prompt = `${sourceName(defs, state, frame)}: choose a card to add to your hand`;
    ask(defs, state, frame, "take", { player: frame.self, kind: "chooseCard", prompt, options: decisionOptions(state, { cards: theirs }), discard: false }, events);
    return;
  }
  state.stack.pop();
  const card = frame.bindings.take;
  if (card == null || !theirs.includes(card)) return;
  theirs.splice(theirs.indexOf(card), 1);
  playerState(state, frame.self).hand.push(card);
  events.push({ type: "CARD_PULLED", player: frame.self, from, card: { id: card, def: state.cards[card]! } });
}

/**
 * The custom handler "returnCursedItem": the controller takes a Cursed Item
 * equipped to a hero in their own party back into their hand, picked as a
 * Decision when there are several. Nothing if there is none.
 */
function returnCursedItemStep(defs: CardIndex, state: GameState, frame: EffectFrame, events: GameEvent[]): void {
  const party = playerState(state, frame.self).party;
  const cursed = party.flatMap((h) => (h.equippedItem !== null && defs.get(state.cards[h.equippedItem]!)?.type === "cursedItem" ? [h.equippedItem] : []));
  if (!("item" in frame.bindings)) {
    if (cursed.length === 0) {
      state.stack.pop();
      return;
    }
    const prompt = `${sourceName(defs, state, frame)}: choose a Cursed Item to return to your hand`;
    ask(defs, state, frame, "item", { player: frame.self, kind: "chooseCard", prompt, options: decisionOptions(state, { cards: cursed }), discard: false }, events);
    return;
  }
  state.stack.pop();
  const item = frame.bindings.item;
  const hero = party.find((h) => item != null && h.equippedItem === item);
  if (hero === undefined || !cursed.includes(item!)) return;
  hero.equippedItem = null;
  playerState(state, frame.self).hand.push(item!);
  events.push({ type: "ITEM_RETURNED", player: frame.self, hero: { id: hero.instanceId, def: state.cards[hero.instanceId]! }, item: { id: item!, def: state.cards[item!]! } });
}

/**
 * The custom handler "stealThenPullSamePlayer": the controller picks another
 * player with a hero or a card as a Decision, STEALs a hero of their choice
 * from that player's party, then pulls a card at random from that same
 * player's hand. A step with nothing to take is skipped.
 */
function stealThenPullSamePlayerStep(defs: CardIndex, state: GameState, frame: EffectFrame, events: GameEvent[]): void {
  const stealable = (id: PlayerId) => unprotected(defs, state, heroesMatching(defs, state, frame.self, { owner: "other" }), "steal").filter((c) => c.owner === id);
  const hasSomething = (id: PlayerId) => stealable(id).length > 0 || playerState(state, id).hand.length > 0;
  const from = playerRef(defs, state, frame, "from", { choose: "other" }, "Choose a player to steal a hero and pull a card from", events, hasSomething);
  if (from === undefined) return;
  if (from === null) {
    state.stack.pop();
    return;
  }
  if (frame.pc === 0) {
    const picked = pickHero(defs, state, frame, "hero", frame.self, stealable(from), "Choose a hero to steal", events);
    if (picked === undefined) return;
    // The pull waits on this frame while the steal's passives run above it.
    frame.pc = 1;
    if (picked !== null) stealHero(defs, state, frame.self, from, picked.hero, events);
    return;
  }
  state.stack.pop();
  if (playerState(state, from).hand.length > 0) pullOne(state, frame.self, from, events);
}

/**
 * The custom handler "stealThenRollIt": the controller STEALs a hero of their
 * choice from another player, the player and the hero each a Decision, then
 * once the steal's passives have run rolls for that hero, spending no action
 * point, if it is still in their party and hasn't rolled this turn.
 */
function stealThenRollItStep(defs: CardIndex, state: GameState, frame: EffectFrame, events: GameEvent[]): void {
  if (frame.pc === 0) {
    const fits = unprotected(defs, state, heroesMatching(defs, state, frame.self, { owner: "other" }), "steal");
    const hasFit = (id: PlayerId) => fits.some((c) => c.owner === id);
    const from = playerRef(defs, state, frame, "from", { choose: "other" }, "Choose a player to steal a hero from", events, hasFit);
    if (from === undefined) return;
    const picked = pickHero(defs, state, frame, "hero", frame.self, fits.filter((c) => c.owner === from), "Choose a hero to steal", events);
    if (picked === undefined) return;
    if (picked === null) {
      state.stack.pop();
      return;
    }
    // The roll waits on this frame while the steal's passives run above it.
    frame.pc = 1;
    stealHero(defs, state, frame.self, picked.owner, picked.hero, events);
    return;
  }
  state.stack.pop();
  const hero = frame.bindings.hero!;
  if (rollableHeroes(defs, state, frame.self).includes(hero)) startHeroRoll(state, frame.self, hero);
}

/**
 * The custom handler "stealAndSwapSelf": the controller STEALs a hero of their
 * choice from another player, the player and the hero each a Decision, then
 * once the steal's passives have run the hero whose effect this is moves to
 * that player's party, if it is still in the controller's.
 */
function stealAndSwapSelfStep(defs: CardIndex, state: GameState, frame: EffectFrame, events: GameEvent[]): void {
  if (frame.pc === 0) {
    const fits = unprotected(defs, state, heroesMatching(defs, state, frame.self, { owner: "other" }), "steal");
    const hasFit = (id: PlayerId) => fits.some((c) => c.owner === id);
    const from = playerRef(defs, state, frame, "from", { choose: "other" }, "Choose a player to steal a hero from", events, hasFit);
    if (from === undefined) return;
    const picked = pickHero(defs, state, frame, "hero", frame.self, fits.filter((c) => c.owner === from), "Choose a hero to steal", events);
    if (picked === undefined) return;
    if (picked === null) {
      state.stack.pop();
      return;
    }
    // The move waits on this frame while the steal's passives run above it.
    frame.pc = 1;
    stealHero(defs, state, frame.self, picked.owner, picked.hero, events);
    return;
  }
  state.stack.pop();
  const to = frame.bindings.from!;
  if (playerState(state, frame.self).party.some((h) => h.instanceId === frame.source)) moveHero(defs, state, frame.self, to, frame.source, events);
}

/** The hero "destroyKeepItem" destroys: another player's, chosen by `self`. */
const ANOTHER_PLAYERS_HERO: HeroFilter = { owner: "other", chosenBy: "self" };

/**
 * DESTROY a hero that `target` allows. Once it is picked, the destroyer's
 * beforeHeroDestroyed passives run, then its owner's; the hero is destroyed
 * only if it is still in the party it was picked from. With `keepItem` (the
 * custom handler "destroyKeepItem"), its item goes to the destroyer's hand
 * instead of the discard pile.
 */
function destroyStep(defs: CardIndex, state: GameState, frame: EffectFrame, target: HeroFilter, keepItem: boolean, events: GameEvent[]): void {
  const candidates = unprotected(defs, state, heroesMatching(defs, state, frame.self, target), "destroy");
  const picked = pickHero(defs, state, frame, "hero", chooserOf(frame, target), candidates, "Choose a hero to destroy", events);
  if (picked === undefined) return;
  if (picked !== null && !("pickedFrom" in frame.bindings)) {
    // Whose party the hero is picked from; the destroyer's beforeHeroDestroyed passives run first, then the owner's.
    frame.bindings.pickedFrom = picked.owner;
    const ctx = { target: picked.hero, owner: picked.owner, by: frame.self };
    if (picked.owner !== frame.self) pushTriggers(defs, state, picked.owner, "beforeHeroDestroyed", ctx);
    pushTriggers(defs, state, frame.self, "beforeHeroDestroyed", ctx);
    return;
  }
  state.stack.pop();
  // Only if it is still in the party it was picked from: a passive may have taken it.
  const owner = frame.bindings.pickedFrom;
  if (picked !== null && owner !== undefined && owner !== null && playerState(state, owner).party.some((h) => h.instanceId === picked.hero)) {
    discardHero(defs, state, "HERO_DESTROYED", frame.self, owner, picked.hero, events, keepItem ? frame.self : undefined);
  }
}

/** What the player pulled from by "pullThenVictimMayDraw" may do. */
const DRAW_A_CARD: Effect = { op: "draw", who: "self", amount: 1 };

/**
 * The custom handler "pullThenVictimMayDraw": the controller pulls `count`
 * cards at random from another player's hand, picked as a Decision among
 * those with cards (all of it, if it has fewer). That player may then draw
 * a card, a "you may" Decision of theirs.
 */
function pullThenVictimMayDrawStep(defs: CardIndex, state: GameState, frame: EffectFrame, count: number, events: GameEvent[]): void {
  const from = playerRef(defs, state, frame, "from", { choose: "otherWithCards" }, `Choose a player to pull ${cards(count)} from`, events);
  if (from === undefined) return;
  if (from === null) {
    state.stack.pop();
    return;
  }
  if (frame.pc < count && playerState(state, from).hand.length > 0) {
    pullOne(state, frame.self, from, events);
    frame.pc++;
    return;
  }
  if (!("draw" in frame.bindings)) {
    const prompt = `${sourceName(defs, state, frame)}: you may draw a card`;
    ask(defs, state, frame, "draw", { player: from, kind: "confirmOptional", prompt, options: YOU_MAY, discard: false, effect: DRAW_A_CARD }, events);
    return;
  }
  state.stack.pop();
  if (frame.bindings.draw === ACCEPT) drawCards(defs, state, from, 1, events);
}

/**
 * The custom handler "pullThenDiscardOneOfThem": the controller pulls
 * `count` cards at random from another player's hand, picked as a Decision
 * among those with cards (all of it, if it has fewer). Then they discard one
 * of exactly the cards just pulled, picked as a Decision.
 */
function pullThenDiscardOneOfThemStep(defs: CardIndex, state: GameState, frame: EffectFrame, count: number, events: GameEvent[]): void {
  const from = playerRef(defs, state, frame, "from", { choose: "otherWithCards" }, `Choose a player to pull ${cards(count)} from`, events);
  if (from === undefined) return;
  if (from === null) {
    state.stack.pop();
    return;
  }
  // frame.pc counts the cards pulled so far; each is remembered by position, as bindings hold single cards.
  if (frame.pc < count && playerState(state, from).hand.length > 0) {
    frame.bindings[`pulled${frame.pc}`] = pullOne(state, frame.self, from, events);
    frame.pc++;
    return;
  }
  const hand = playerState(state, frame.self).hand;
  const pulled = Object.entries(frame.bindings)
    .filter(([key, card]) => key.startsWith("pulled") && card != null && hand.includes(card))
    .map(([, card]) => card!);
  if (!("discard" in frame.bindings)) {
    if (pulled.length === 0) {
      state.stack.pop();
      return;
    }
    const prompt = `${sourceName(defs, state, frame)}: choose one of the pulled cards to discard`;
    ask(defs, state, frame, "discard", { player: frame.self, kind: "chooseCardFromHand", prompt, options: decisionOptions(state, { cards: pulled }), discard: true }, events);
    return;
  }
  state.stack.pop();
  const card = frame.bindings.discard;
  if (card != null && pulled.includes(card)) discardFromHand(state, frame.self, card, events);
}

/**
 * The custom handler "drawRevealThen": `self` draws `params.count` cards. If
 * any of them still in their hand is of the type `params.cardType` names,
 * they may reveal one, picked as a Decision when there are several, and then
 * the effect `params.then` names runs (REVEAL_THEN).
 */
function drawRevealThenStep(defs: CardIndex, state: GameState, frame: EffectFrame, params: Record<string, unknown>, events: GameEvent[]): void {
  const hand = playerState(state, frame.self).hand;
  if (frame.pc === 0) {
    // Draws land at the end of the hand; remembered by position, as bindings hold single cards.
    const before = hand.length;
    frame.pc = 1;
    drawCards(defs, state, frame.self, params.count as number, events);
    hand.slice(before).forEach((card, i) => (frame.bindings[`drawn${i}`] = card));
    return;
  }
  const matching = Object.entries(frame.bindings)
    .filter(([key, card]) => key.startsWith("drawn") && card != null && hand.includes(card) && defs.get(state.cards[card]!)?.type === params.cardType)
    .map(([, card]) => card!);
  const then = REVEAL_THEN[params.then as string]!;
  if (!("reveal" in frame.bindings)) {
    if (matching.length === 0) {
      state.stack.pop();
      return;
    }
    const prompt = `${sourceName(defs, state, frame)}: you may reveal a drawn ${params.cardType} card`;
    ask(defs, state, frame, "reveal", { player: frame.self, kind: "confirmOptional", prompt, options: YOU_MAY, discard: false, effect: then }, events);
    return;
  }
  if (frame.bindings.reveal !== ACCEPT || matching.length === 0) {
    state.stack.pop();
    return;
  }
  if (!("revealed" in frame.bindings)) {
    const prompt = `${sourceName(defs, state, frame)}: choose a card to reveal`;
    ask(defs, state, frame, "revealed", { player: frame.self, kind: "chooseCardFromHand", prompt, options: decisionOptions(state, { cards: matching }), discard: false }, events);
    return;
  }
  const card = frame.bindings.revealed;
  if (card == null || !matching.includes(card)) {
    state.stack.pop();
    return;
  }
  events.push({ type: "CARD_REVEALED", player: frame.self, card: { id: card, def: state.cards[card]! } });
  become(state, frame, then);
}

/**
 * The custom handler "drawPlayIfType": `self` draws `params.count` cards. If
 * any of them still in their hand is of the type `params.cardType` names and
 * can be played, they may play one for free (a "you may" Decision, then one
 * for which card when there are several, and one for an item's hero), as a
 * playFromHand would. If they do, they draw `params.thenDraw` more cards, if
 * set, once that play has resolved or been stopped by a Challenge.
 */
function drawPlayIfTypeStep(defs: CardIndex, state: GameState, frame: EffectFrame, params: Record<string, unknown>, events: GameEvent[]): void {
  const hand = playerState(state, frame.self).hand;
  if (frame.pc === 0) {
    // Draws land at the end of the hand; remembered by position, as bindings hold single cards.
    const before = hand.length;
    frame.pc = 1;
    drawCards(defs, state, frame.self, params.count as number, events);
    hand.slice(before).forEach((card, i) => (frame.bindings[`drawn${i}`] = card));
    return;
  }
  if (frame.pc === 2) {
    // The free play has resolved.
    state.stack.pop();
    if (params.thenDraw !== undefined) drawCards(defs, state, frame.self, params.thenDraw as number, events);
    return;
  }
  const drawn = Object.entries(frame.bindings)
    .filter(([key, card]) => key.startsWith("drawn") && card != null)
    .map(([, card]) => card!);
  const played = mayPlayOneFree(defs, state, frame, drawn, [params.cardType as CardType], "drawn", events);
  if (played === undefined) return;
  if (played === null) {
    state.stack.pop();
    return;
  }
  // The frame stays below the play, to draw more once it has resolved.
  frame.pc = 2;
  played();
}

/**
 * The custom handler "pullPlayIfType": `self` pulls a card at random from
 * another player's hand, picked as a Decision among those with cards. If it
 * is of the type `params.cardType` names and can be played, they may play it
 * for free, as a playFromHand would.
 */
function pullPlayIfTypeStep(defs: CardIndex, state: GameState, frame: EffectFrame, params: Record<string, unknown>, events: GameEvent[]): void {
  const from = playerRef(defs, state, frame, "from", { choose: "otherWithCards" }, "Choose a player to pull a card from", events);
  if (from === undefined) return;
  if (from === null) {
    state.stack.pop();
    return;
  }
  if (frame.pc === 0) {
    frame.bindings.pulled = pullOne(state, frame.self, from, events);
    frame.pc = 1;
    return;
  }
  const pulled = frame.bindings.pulled;
  const played = mayPlayOneFree(defs, state, frame, pulled == null ? [] : [pulled], [params.cardType as CardType], "pulled", events);
  if (played === undefined) return;
  state.stack.pop();
  played?.();
}

/**
 * `frame.self` may play one of `cards`, still in their hand, of one of
 * `cardTypes` and playable, for free, as a playFromHand would: a "you may"
 * Decision, then one for which card when there are several, and one for an
 * item's hero. Undefined while a Decision is open; null when nothing is
 * played; else the play, to push once the caller has settled its frame.
 */
export function mayPlayOneFree(
  defs: CardIndex,
  state: GameState,
  frame: EffectFrame,
  cards: CardInstanceId[],
  cardTypes: readonly CardType[],
  how: string,
  events: GameEvent[],
): (() => void) | null | undefined {
  const cardType = cardTypes[0];
  const playThem: Extract<Effect, { op: "playFromHand" }> = { op: "playFromHand", who: "self", filter: { types: [...cardTypes] }, free: true };
  const plays = new Map([...playsFrom(defs, state, frame.self, playThem)].filter(([card]) => cards.includes(card)));
  if (!("play" in frame.bindings)) {
    if (plays.size === 0) return null;
    const prompt = `${sourceName(defs, state, frame)}: you may play a ${how} ${cardType} card`;
    ask(defs, state, frame, "play", { player: frame.self, kind: "confirmOptional", prompt, options: YOU_MAY, discard: false, effect: playThem }, events);
    return undefined;
  }
  if (frame.bindings.play !== ACCEPT || plays.size === 0) return null;
  if (!("card" in frame.bindings)) {
    const prompt = `${sourceName(defs, state, frame)}: choose a card to play`;
    ask(defs, state, frame, "card", { player: frame.self, kind: "chooseCardFromHand", prompt, options: decisionOptions(state, { cards: [...plays.keys()] }), discard: false }, events);
    return undefined;
  }
  const card = frame.bindings.card;
  const play = card == null ? undefined : plays.get(card);
  if (play === undefined) return null;
  if (play.action === "PLAY_ITEM" && !("hero" in frame.bindings)) {
    const prompt = `${sourceName(defs, state, frame)}: choose a hero to equip`;
    ask(defs, state, frame, "hero", { player: frame.self, kind: "chooseHero", prompt, options: decisionOptions(state, { cards: play.targets }), discard: false }, events);
    return undefined;
  }
  const hero = play.action === "PLAY_ITEM" ? frame.bindings.hero! : null;
  return () => pushCardPlay(state, frame.self, card!, play.action, hero);
}

/**
 * The custom handler "discardUpToThenDestroyEach": `self` discards up to
 * `params.max` cards, one at a time: a "you may" Decision, then a Decision
 * for which card. They stop when they decline, reach the max or run out of
 * cards. Then they DESTROY a Hero card for each card discarded.
 */
function discardUpToThenDestroyEachStep(defs: CardIndex, state: GameState, frame: EffectFrame, params: Record<string, unknown>, events: GameEvent[]): void {
  const hand = playerState(state, frame.self).hand;
  const max = params.max as number;
  // frame.pc counts the cards discarded so far.
  const more = `more${frame.pc}`;
  const declined = more in frame.bindings && frame.bindings[more] !== ACCEPT;
  if (!declined && frame.pc < max && hand.length > 0) {
    if (!(more in frame.bindings)) {
      const prompt = `${sourceName(defs, state, frame)}: you may discard a card to destroy a hero (${frame.pc} of up to ${max} discarded)`;
      ask(defs, state, frame, more, { player: frame.self, kind: "confirmOptional", prompt, options: YOU_MAY, discard: false, effect: DESTROY_A_HERO }, events);
      return;
    }
    const key = `card${frame.pc}`;
    if (!(key in frame.bindings)) {
      const prompt = `${sourceName(defs, state, frame)}: choose a card to discard`;
      ask(defs, state, frame, key, { player: frame.self, kind: "chooseCardFromHand", prompt, options: decisionOptions(state, { cards: hand }), discard: true }, events);
      return;
    }
    const card = frame.bindings[key];
    if (card != null && hand.includes(card)) {
      discardFromHand(state, frame.self, card, events);
      frame.pc++;
      return;
    }
  }
  if (frame.pc === 0) state.stack.pop();
  else become(state, frame, { op: "sequence", steps: Array.from({ length: frame.pc }, () => DESTROY_A_HERO) });
}

/**
 * The custom handler "lookTopTakeOne": `self` looks at the top
 * `params.count` cards of the main deck and adds one to their hand, picked
 * as a Decision. Then they put the others back on top in the order they
 * pick, one Decision per card, the first picked on top. A deck short of
 * `count` gets the discard pile shuffled under it, as a draw would; with
 * still too few cards, they look at what there is.
 */
function lookTopTakeOneStep(defs: CardIndex, state: GameState, frame: EffectFrame, params: Record<string, unknown>, events: GameEvent[]): void {
  const count = params.count as number;
  if (frame.pc === 0) {
    if (state.mainDeck.length < count) reshuffleDiscardPile(state, events);
    // The cards stay in the deck until placed; remembered by position, as bindings hold single cards.
    state.mainDeck.slice(0, count).forEach((card, i) => (frame.bindings[`look${i}`] = card));
    frame.pc = 1;
  }
  const looked = Object.entries(frame.bindings)
    .filter(([key, card]) => key.startsWith("look") && card != null && state.mainDeck.includes(card))
    .map(([, card]) => card!);
  if (frame.pc === 1) {
    if (looked.length === 0) {
      state.stack.pop();
      return;
    }
    if (!("take" in frame.bindings)) {
      const prompt = `${sourceName(defs, state, frame)}: choose a card to add to your hand`;
      ask(defs, state, frame, "take", { player: frame.self, kind: "chooseCard", prompt, options: decisionOptions(state, { cards: looked }), discard: false }, events);
      return;
    }
    frame.pc = 2;
    const card = frame.bindings.take;
    if (card != null && looked.includes(card)) {
      state.mainDeck = state.mainDeck.filter((c) => c !== card);
      playerState(state, frame.self).hand.push(card);
      events.push({ type: "CARD_SEARCHED", player: frame.self, from: "mainDeck", card: { id: card, def: state.cards[card]! } });
    }
    return;
  }
  // The cards placed so far, the first on top.
  const placed: CardInstanceId[] = [];
  for (let i = 0; `top${i}` in frame.bindings; i++) placed.push(frame.bindings[`top${i}`]!);
  const left = looked.filter((c) => !placed.includes(c));
  if (left.length > 0) {
    const prompt = `${sourceName(defs, state, frame)}: choose the card to put on top of the deck (${placed.length + 1} of ${placed.length + left.length})`;
    ask(defs, state, frame, `top${placed.length}`, { player: frame.self, kind: "chooseCard", prompt, options: decisionOptions(state, { cards: left }), discard: false }, events);
    return;
  }
  state.stack.pop();
  state.mainDeck = [...placed, ...state.mainDeck.filter((c) => !placed.includes(c))];
}

/**
 * The custom handler "eachOtherWithClass": each other player with a hero of
 * class `params.heroClass` in their party (a Mask counts), in turn order
 * after `self`, is affected by `params.then`: "discard", they discard a card
 * they pick as a Decision; "pull", `self` pulls a card at random from their
 * hand. A player with no cards is skipped.
 */
function eachOtherWithClassStep(defs: CardIndex, state: GameState, frame: EffectFrame, params: Record<string, unknown>, events: GameEvent[]): void {
  frame.players ??= fromPlayer(state, frame.self)
    .slice(1)
    .filter((id) => playerState(state, id).party.some((h) => heroClass(defs, state, h.instanceId) === params.heroClass));
  const next = frame.players[frame.pc];
  if (next === undefined) {
    state.stack.pop();
    return;
  }
  const hand = playerState(state, next).hand;
  if (hand.length > 0) {
    if (params.then === "pull") pullOne(state, frame.self, next, events);
    else {
      const key = `discard${frame.pc}`;
      if (!(key in frame.bindings)) {
        const prompt = `${sourceName(defs, state, frame)}: choose a card to discard`;
        ask(defs, state, frame, key, { player: next, kind: "chooseCardFromHand", prompt, options: decisionOptions(state, { cards: hand }), discard: true }, events);
        return;
      }
      const card = frame.bindings[key];
      if (card != null && hand.includes(card)) discardFromHand(state, next, card, events);
    }
  }
  frame.pc++;
}

/**
 * The custom handler "eachOtherDiscardsTakeOne": each other player with
 * cards, in turn order after `self`, discards a card they pick as a Decision.
 * Then `self` picks one of those discards as a Decision and takes it from the
 * discard pile into their hand. Nothing if nobody else has cards.
 */
function eachOtherDiscardsTakeOneStep(defs: CardIndex, state: GameState, frame: EffectFrame, events: GameEvent[]): void {
  frame.players ??= fromPlayer(state, frame.self).slice(1);
  const next = frame.players[frame.pc];
  if (next !== undefined) {
    const hand = playerState(state, next).hand;
    if (hand.length > 0) {
      const key = `discard${frame.pc}`;
      if (!(key in frame.bindings)) {
        const prompt = `${sourceName(defs, state, frame)}: choose a card to discard`;
        ask(defs, state, frame, key, { player: next, kind: "chooseCardFromHand", prompt, options: decisionOptions(state, { cards: hand }), discard: true }, events);
        return;
      }
      const card = frame.bindings[key];
      if (card != null && hand.includes(card)) discardFromHand(state, next, card, events);
    }
    frame.pc++;
    return;
  }
  // Only the discards still in the pile: a passive may have moved one.
  const discards = frame.players.map((_, i) => frame.bindings[`discard${i}`]).filter((c): c is string => c != null && state.discardPile.includes(c));
  if (!("take" in frame.bindings)) {
    if (discards.length === 0) {
      state.stack.pop();
      return;
    }
    const prompt = `${sourceName(defs, state, frame)}: choose a discarded card to take`;
    ask(defs, state, frame, "take", { player: frame.self, kind: "chooseCard", prompt, options: decisionOptions(state, { cards: discards }), discard: false }, events);
    return;
  }
  state.stack.pop();
  const card = frame.bindings.take;
  if (card == null || !discards.includes(card)) return;
  state.discardPile = state.discardPile.filter((c) => c !== card);
  playerState(state, frame.self).hand.push(card);
  events.push({ type: "CARD_SEARCHED", player: frame.self, from: "discardPile", card: { id: card, def: state.cards[card]! } });
}

/**
 * The custom handler "eachOtherGivesCard": each other player with cards, in
 * turn order after `self`, picks a card from their hand as a Decision and
 * gives it to `self`. A player with no cards is skipped.
 */
function eachOtherGivesCardStep(defs: CardIndex, state: GameState, frame: EffectFrame, events: GameEvent[]): void {
  frame.players ??= fromPlayer(state, frame.self).slice(1);
  const next = frame.players[frame.pc];
  if (next === undefined) {
    state.stack.pop();
    return;
  }
  const hand = playerState(state, next).hand;
  if (hand.length > 0) {
    const key = `give${frame.pc}`;
    if (!(key in frame.bindings)) {
      const prompt = `${sourceName(defs, state, frame)}: choose a card to give`;
      ask(defs, state, frame, key, { player: next, kind: "chooseCardFromHand", prompt, options: decisionOptions(state, { cards: hand }), discard: false }, events);
      return;
    }
    const card = frame.bindings[key];
    if (card != null && hand.includes(card)) {
      hand.splice(hand.indexOf(card), 1);
      playerState(state, frame.self).hand.push(card);
      events.push({ type: "CARD_PULLED", player: frame.self, from: next, card: { id: card, def: state.cards[card]! } });
    }
  }
  frame.pc++;
}

/**
 * `who` discards `amount` cards, or their whole hand if it has fewer: one
 * Decision per card, "Choose a card to discard (1 of 2)". With chosenBy "discarder",
 * the player who discards picks them. A chooser can only pick cards they can
 * see, so when someone else chooses, each card is taken at random from the
 * hand instead.
 */
function discardStep(defs: CardIndex, state: GameState, frame: EffectFrame, effect: Extract<Effect, { op: "discard" }>, events: GameEvent[]): void {
  const who = playerRef(defs, state, frame, "who", effect.who, `Choose a player to discard ${cards(effect.amount)}`, events);
  if (who === undefined) return;
  const hand = who === null ? [] : playerState(state, who).hand;
  const left = Math.min(effect.amount - frame.pc, hand.length);
  if (who === null || left <= 0) {
    state.stack.pop();
    return;
  }
  const chooser = effect.chosenBy === "discarder" ? who : playerRef(defs, state, frame, "chosenBy", effect.chosenBy, "Choose who picks the discards", events);
  if (chooser === undefined) return;
  if (chooser === null) {
    state.stack.pop();
    return;
  }
  let card: string;
  if (chooser === who) {
    const key = `card${frame.pc}`;
    if (!(key in frame.bindings)) {
      const prompt = `Choose a card to discard (${frame.pc + 1} of ${frame.pc + left})`;
      ask(defs, state, frame, key, { player: who, kind: "chooseCardFromHand", prompt, options: decisionOptions(state, { cards: hand }), discard: true }, events);
      return;
    }
    card = frame.bindings[key]!;
  } else {
    let i: number;
    [i, state.rng] = nextInt(hand.length, state.rng);
    card = hand[i]!;
  }
  discardFromHand(state, who, card, events);
  frame.pc++;
}

/**
 * `who` plays a Hero, Item or Magic card that fits the filter from their hand,
 * picked as a Decision, and an item's hero as a second one. It is played as
 * the turn action would play it, Challenge Window and all, but with no AP
 * spent when `free`. Otherwise it costs that action's AP, so only the active
 * player can pay, and only cards they can pay for are offered. Nothing
 * happens if no card fits.
 */
function playFromHandStep(defs: CardIndex, state: GameState, frame: EffectFrame, effect: Extract<Effect, { op: "playFromHand" }>, events: GameEvent[]): void {
  // Only players with a card they can play, as with steal.
  const who = playerRef(defs, state, frame, "who", effect.who, "Choose a player to play a card", events, (id) => playsFrom(defs, state, id, effect).size > 0);
  if (who === undefined) return;
  const plays = who === null ? new Map<CardInstanceId, CardPlayOption>() : playsFrom(defs, state, who, effect);
  if (!("card" in frame.bindings)) {
    if (plays.size === 0) {
      state.stack.pop();
      return;
    }
    const prompt = `${sourceName(defs, state, frame)}: choose a card to play`;
    ask(defs, state, frame, "card", { player: who!, kind: "chooseCardFromHand", prompt, options: decisionOptions(state, { cards: [...plays.keys()] }), discard: false }, events);
    return;
  }
  const card = frame.bindings.card!;
  const play = plays.get(card)!;
  if (play.action === "PLAY_ITEM" && !("hero" in frame.bindings)) {
    const prompt = `${sourceName(defs, state, frame)}: choose a hero to equip`;
    ask(defs, state, frame, "hero", { player: who!, kind: "chooseHero", prompt, options: decisionOptions(state, { cards: play.targets }), discard: false }, events);
    return;
  }
  state.stack.pop();
  if (!effect.free) state.actionPoints -= actionCost(defs, state, who!, play.action);
  pushCardPlay(state, who!, card, play.action, play.action === "PLAY_ITEM" ? frame.bindings.hero! : null);
}

interface CardPlayOption {
  action: ChallengeableAction;
  /** For an item, the heroes it can go on. */
  targets: CardInstanceId[];
}

/** The cards in `who`'s hand a playFromHand lets them play: those that fit, and, unless it is free, that they can pay for. */
function playsFrom(defs: CardIndex, state: GameState, who: PlayerId, effect: Extract<Effect, { op: "playFromHand" }>): Map<CardInstanceId, CardPlayOption> {
  const payable = (action: ChallengeableAction) => effect.free || (who === state.activePlayer && actionCost(defs, state, who, action) <= state.actionPoints);
  const fits = (card: CardInstanceId) => fitsFilter(defs, state, card, effect.filter);
  const plays = new Map<CardInstanceId, CardPlayOption>();
  if (payable("PLAY_HERO")) for (const card of playableHeroes(defs, state, who).filter(fits)) plays.set(card, { action: "PLAY_HERO", targets: [] });
  if (payable("PLAY_ITEM")) {
    for (const { card, targetHero } of playableItems(defs, state, who).filter((p) => fits(p.card))) {
      const play = plays.get(card) ?? { action: "PLAY_ITEM", targets: [] };
      play.targets.push(targetHero);
      plays.set(card, play);
    }
  }
  if (payable("PLAY_MAGIC")) for (const card of playableMagic(defs, state, who).filter(fits)) plays.set(card, { action: "PLAY_MAGIC", targets: [] });
  return plays;
}

/**
 * `who` takes `amount` cards that fit the filter from `pile` into their hand,
 * or as many as fit if fewer do: one Decision per card, "Choose a card to take (1 of 2)".
 * The main deck is shuffled afterwards.
 */
function searchStep(
  defs: CardIndex,
  state: GameState,
  frame: EffectFrame,
  effect: Extract<Effect, { op: "searchDiscard" | "searchDeck" }>,
  pile: "discardPile" | "mainDeck",
  events: GameEvent[],
): void {
  const who = playerRef(defs, state, frame, "who", effect.who, `Choose a player to take ${cards(effect.amount)}`, events);
  if (who === undefined) return;
  const fits = state[pile].filter((c) => fitsFilter(defs, state, c, effect.filter));
  const left = Math.min(effect.amount - frame.pc, fits.length);
  if (who === null || left <= 0) {
    state.stack.pop();
    // Whoever searched the deck has seen its order.
    if (who !== null && pile === "mainDeck") [state.mainDeck, state.rng] = shuffle(state.mainDeck, state.rng);
    return;
  }
  const key = `card${frame.pc}`;
  if (!(key in frame.bindings)) {
    const prompt = `${sourceName(defs, state, frame)}: choose a card to take (${frame.pc + 1} of ${frame.pc + left})`;
    ask(defs, state, frame, key, { player: who, kind: "chooseCard", prompt, options: decisionOptions(state, { cards: fits }), discard: false }, events);
    return;
  }
  const card = frame.bindings[key]!;
  state[pile] = state[pile].filter((c) => c !== card);
  playerState(state, who).hand.push(card);
  events.push({ type: "CARD_SEARCHED", player: who, from: pile, card: { id: card, def: state.cards[card]! } });
  frame.pc++;
}

/** Whether `card` fits a CardFilter (§5.2): one of its types, and of its class, if it names them. */
function fitsFilter(defs: CardIndex, state: GameState, card: CardInstanceId, filter: CardFilter): boolean {
  const def = defs.get(state.cards[card]!);
  if (def === undefined) return false;
  if (filter.types !== undefined && !filter.types.includes(def.type)) return false;
  if (filter.class !== undefined && !("class" in def && def.class === filter.class)) return false;
  return true;
}

/**
 * The player `ref` names: `self`, the active player, or one `frame.self`
 * picks, asked as a Decision stored under `key`. Undefined while that
 * Decision is being asked; null when nobody fits the filter, so the op does nothing.
 */
function playerRef(
  defs: CardIndex,
  state: GameState,
  frame: EffectFrame,
  key: string,
  ref: PlayerRef,
  prompt: string,
  events: GameEvent[],
  /** What else a chosen player must be, for the op to have a target. */
  eligible: (id: PlayerId) => boolean = () => true,
): PlayerId | null | undefined {
  if (ref === "self") return frame.self;
  if (ref === "activePlayer") return state.activePlayer;
  if (key in frame.bindings) return frame.bindings[key];
  const players = state.turnOrder.filter((id) => matchesFilter(state, frame.self, id, ref.choose) && eligible(id));
  ask(defs, state, frame, key, { player: frame.self, kind: "choosePlayer", prompt, options: decisionOptions(state, { players }), discard: false }, events);
  return undefined;
}

/** Whether `id` passes `filter`, seen from `me` (§5.2): the "other…" filters leave `me` out. */
function matchesFilter(state: GameState, me: PlayerId, id: PlayerId, filter: PlayerFilter): boolean {
  const p = playerState(state, id);
  switch (filter) {
    case "any":
      return true;
    case "self":
      return id === me;
    case "other":
      return id !== me;
    case "withHeroes":
      return p.party.length > 0;
    case "withCards":
      return p.hand.length > 0;
    case "otherWithHeroes":
      return id !== me && p.party.length > 0;
    case "otherWithCards":
      return id !== me && p.hand.length > 0;
  }
}

export function sourceName(defs: CardIndex, state: GameState, frame: EffectFrame): string {
  return defs.get(state.cards[frame.source]!)?.name ?? "Effect";
}

function heroes(n: number): string {
  return n === 1 ? "1 hero" : `${n} heroes`;
}

function cards(n: number): string {
  return n === 1 ? "1 card" : `${n} cards`;
}
