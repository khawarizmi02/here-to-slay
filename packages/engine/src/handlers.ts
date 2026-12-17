import { CARD_TYPES, CardLoadError, HERO_CLASSES, type CardDef, type CardType, type Effect, type PassiveAbility } from "@here-to-slay/cards";
import { heroDef } from "./heroes.js";
import { stealHero, unprotected } from "./party.js";
import { RULES } from "./passives.js";
import { playerState } from "./players.js";
import { ask, effectFrame, mayPlayOneFree, sourceName } from "./stack.js";
import { ACCEPT, DECLINE, type CardIndex, type EffectFrame, type GameEvent, type GameState, type ModifierWindowFrame, type ProtectAgainst } from "./types.js";

/*
 * Passive handlers (TECHNICAL_DESIGN.md §5.4): what a passive runs when the
 * effect DSL can't say what its card does. A handler runs as an effect on
 * the stack, so it may ask Decisions, and reads its hook's context from
 * `frame.hook`.
 */

/**
 * Steps a passive handler's frame, the top of the stack, like any effect
 * op: it pops the frame once done, and may ask a Decision first.
 */
export type PassiveHandler = (defs: CardIndex, state: GameState, frame: EffectFrame, events: GameEvent[]) => void;

/** The passive handlers the engine runs, by name. */
export const PASSIVE_HANDLERS: Readonly<Record<string, PassiveHandler>> = {
  modifierPlusMinusOne,
  discardOnHeroSuccess,
  bonusWhenOthersModifyYourRoll,
  mayDrawOnHeroSuccess,
  challengerDiscards,
  stealInsteadOfDestroy,
  mayDrawWhenHeroDestroyed,
  mayPlayDrawnItem,
  mayPlayDrawnMagic,
  revealDrawnModifierToDraw,
};

/** The options of `modifierPlusMinusOne`'s Decision, by the value each adds. */
const PLUS_OR_MINUS_ONE = [
  { id: "1", label: "+1" },
  { id: "-1", label: "-1" },
];

/**
 * onModifierPlayed: when the controller played the Modifier, they choose
 * +1 or -1, added to the roll it went on while its Modifier Window is still open.
 */
function modifierPlusMinusOne(defs: CardIndex, state: GameState, frame: EffectFrame, events: GameEvent[]): void {
  const { by, roll: rollId } = frame.hook!;
  if (by !== frame.controller) {
    state.stack.pop();
    return;
  }
  if (!("value" in frame.bindings)) {
    const prompt = `${sourceName(defs, state, frame)}: +1 or -1 to the roll?`;
    ask(defs, state, frame, "value", { player: frame.controller, kind: "chooseOption", prompt, options: PLUS_OR_MINUS_ONE, discard: false }, events);
    return;
  }
  state.stack.pop();
  adjustRoll(state, frame, rollId!, Number(frame.bindings.value), events);
}

/**
 * onModifierPlayed: when another player played the Modifier on one of the
 * controller's rolls, +1 to that roll while its Modifier Window is still open.
 */
function bonusWhenOthersModifyYourRoll(_defs: CardIndex, state: GameState, frame: EffectFrame, events: GameEvent[]): void {
  state.stack.pop();
  const { by, roll, roller } = frame.hook!;
  if (roller !== frame.controller || by === frame.controller) return;
  adjustRoll(state, frame, roll!, 1, events);
}

/** Adds `value` to the roll `rollId`, if it is still in an open Modifier Window, for the passive on `frame`. */
function adjustRoll(state: GameState, frame: EffectFrame, rollId: string, value: number, events: GameEvent[]): void {
  const windows = state.stack.filter((f): f is ModifierWindowFrame => f.kind === "modifierWindow");
  const roll = windows.flatMap((w) => w.rolls).find((r) => r.roll === rollId);
  if (roll === undefined) return;
  roll.total += value;
  events.push({ type: "ROLL_ADJUSTED", player: frame.controller, card: { id: frame.source, def: state.cards[frame.source]! }, roll: rollId, value, total: roll.total });
}

/**
 * afterRoll: when a roll for the effect of the hero carrying it succeeds,
 * its controller discards a card of their choice. A failed roll, or an
 * empty hand, does nothing.
 */
function discardOnHeroSuccess(_defs: CardIndex, state: GameState, frame: EffectFrame): void {
  state.stack.pop();
  const { rollKind, succeeded } = frame.hook!;
  if (rollKind !== "heroEffect" || succeeded !== true) return;
  state.stack.push(effectFrame({ op: "discard", who: "self", amount: 1, chosenBy: "discarder" }, frame.controller, frame.controller, frame.source));
}

/**
 * afterRoll: when a roll for a hero's effect succeeds, its controller may
 * draw a card. A failed roll, or any other roll, does nothing.
 */
function mayDrawOnHeroSuccess(_defs: CardIndex, state: GameState, frame: EffectFrame): void {
  state.stack.pop();
  const { rollKind, succeeded } = frame.hook!;
  if (rollKind !== "heroEffect" || succeeded !== true) return;
  const draw = { op: "optional", chooser: "self", effect: { op: "draw", who: "self", amount: 1 } } as const;
  state.stack.push(effectFrame(draw, frame.controller, frame.controller, frame.source));
}

/**
 * onHeroLeaveParty: each time a hero in the controller's party is
 * destroyed, they may draw a card. A hero sacrificed or stolen does nothing.
 */
function mayDrawWhenHeroDestroyed(_defs: CardIndex, state: GameState, frame: EffectFrame): void {
  state.stack.pop();
  const { how, owner } = frame.hook!;
  if (how !== "destroyed" || owner !== frame.controller) return;
  const draw = { op: "optional", chooser: "self", effect: { op: "draw", who: "self", amount: 1 } } as const;
  state.stack.push(effectFrame(draw, frame.controller, frame.controller, frame.source));
}

/**
 * onCardDrawn: each time the controller draws an Item card, Cursed or not,
 * they may play it at once, for free, Challenge Window and all. Not asked if
 * it has no hero to go on, or has already left their hand.
 */
function mayPlayDrawnItem(defs: CardIndex, state: GameState, frame: EffectFrame, events: GameEvent[]): void {
  mayPlayDrawn(defs, state, frame, ["item", "cursedItem"], events);
}

/**
 * onCardDrawn: each time the controller draws a Magic card, they may play it
 * at once, for free, Challenge Window and all. Not asked if it has already
 * left their hand.
 */
function mayPlayDrawnMagic(defs: CardIndex, state: GameState, frame: EffectFrame, events: GameEvent[]): void {
  mayPlayDrawn(defs, state, frame, ["magic"], events);
}

/** onCardDrawn: the controller may play the drawn card for free if it is one of `cardTypes`. */
function mayPlayDrawn(defs: CardIndex, state: GameState, frame: EffectFrame, cardTypes: readonly CardType[], events: GameEvent[]): void {
  const { card } = frame.hook!;
  const played = mayPlayOneFree(defs, state, frame, card === undefined ? [] : [card], cardTypes, "drawn", events);
  if (played === undefined) return;
  state.stack.pop();
  played?.();
}

/**
 * onCardDrawn: each time the controller draws a Modifier card, they may
 * reveal it and draw a second card, a "you may" Decision. Not asked if it
 * has already left their hand.
 */
function revealDrawnModifierToDraw(defs: CardIndex, state: GameState, frame: EffectFrame, events: GameEvent[]): void {
  const { card } = frame.hook!;
  if (card === undefined || defs.get(state.cards[card]!)?.type !== "modifier" || !playerState(state, frame.controller).hand.includes(card)) {
    state.stack.pop();
    return;
  }
  if (!("reveal" in frame.bindings)) {
    const prompt = `${sourceName(defs, state, frame)}: reveal the Modifier you drew to draw a second card?`;
    ask(defs, state, frame, "reveal", { player: frame.controller, kind: "confirmOptional", prompt, options: YOU_MAY, discard: false }, events);
    return;
  }
  state.stack.pop();
  if (frame.bindings.reveal !== ACCEPT) return;
  events.push({ type: "CARD_REVEALED", player: frame.controller, card: { id: card, def: state.cards[card]! } });
  state.stack.push(effectFrame({ op: "draw", who: "self", amount: 1 }, frame.controller, frame.controller, frame.source));
}

/**
 * onChallenged: each time another player challenges the controller, that
 * player discards a card of their choice. An empty hand discards nothing.
 */
function challengerDiscards(_defs: CardIndex, state: GameState, frame: EffectFrame): void {
  state.stack.pop();
  const { by } = frame.hook!;
  if (by === undefined || by === frame.controller) return;
  state.stack.push(effectFrame({ op: "discard", who: "self", amount: 1, chosenBy: "discarder" }, frame.controller, by, frame.source));
}

/** The options of a "you may" Decision: Decline always comes first (§6.4). */
const YOU_MAY = [
  { id: DECLINE, label: "Decline" },
  { id: ACCEPT, label: "Accept" },
];

/**
 * beforeHeroDestroyed: when the controller would destroy another player's
 * hero, they may steal it instead, a "you may" Decision. Not asked if the
 * hero has already left that party, or the party is protected from steals.
 */
function stealInsteadOfDestroy(defs: CardIndex, state: GameState, frame: EffectFrame, events: GameEvent[]): void {
  const { by, owner, target } = frame.hook!;
  if (
    by !== frame.controller ||
    owner === undefined ||
    owner === frame.controller ||
    target === undefined ||
    unprotected(defs, state, [{ owner, hero: target }], "steal").length === 0 ||
    !playerState(state, owner).party.some((h) => h.instanceId === target)
  ) {
    state.stack.pop();
    return;
  }
  if (!("steal" in frame.bindings)) {
    const prompt = `${sourceName(defs, state, frame)}: steal ${heroDef(defs, state, target)!.name} instead of destroying it?`;
    ask(defs, state, frame, "steal", { player: frame.controller, kind: "confirmOptional", prompt, options: YOU_MAY, discard: false }, events);
    return;
  }
  state.stack.pop();
  if (frame.bindings.steal === ACCEPT) stealHero(defs, state, frame.controller, owner, target, events);
}

/**
 * Handlers the local card data already names, each waiting on its own
 * issue. They load, so the cards naming them still play, but throw if they
 * ever run. Until then those cards keep them on a `modifyRollTotal` passive
 * with no value, which adds nothing.
 */
export const PENDING_PASSIVE_HANDLERS: Readonly<Record<string, string>> = {
  spendApToPull: "#135",
  discardItemInsteadOfHero: "#136",
};

/** The passive handler named `name`. Throws for a pending handler, or one the engine doesn't know. */
export function passiveHandler(name: string): PassiveHandler {
  if (Object.hasOwn(PASSIVE_HANDLERS, name)) return PASSIVE_HANDLERS[name]!;
  if (Object.hasOwn(PENDING_PASSIVE_HANDLERS, name)) {
    throw new Error(`The passive handler "${name}" isn't built yet (${PENDING_PASSIVE_HANDLERS[name]})`);
  }
  throw new Error(`Unknown passive handler "${name}"`);
}

/**
 * Fails loudly, as the cards load, when a passive names a handler the
 * engine doesn't know, or an effect's custom handler gets params it can't
 * run with: a CardLoadError naming each card and field.
 */
export function checkHandlers(defs: readonly CardDef[]): void {
  const problems: string[] = [];
  for (const def of defs) {
    const [field, passive] = passiveOf(def);
    const name = passive?.handler;
    const isRule = (RULES as readonly string[]).includes(name ?? "");
    if (passive?.hook === "rule") {
      if (!isRule) problems.push(`card "${def.id}": field "${field}.handler": unknown rule "${name}"`);
    } else if (isRule) {
      problems.push(`card "${def.id}": field "${field}.hook": "${name}" is a rule: it needs the "rule" hook`);
    } else if (name !== undefined && !Object.hasOwn(PASSIVE_HANDLERS, name) && !Object.hasOwn(PENDING_PASSIVE_HANDLERS, name)) {
      problems.push(`card "${def.id}": field "${field}.handler": unknown passive handler "${name}"`);
    }
    for (const [path, effect] of effectsOf(def)) {
      for (const problem of customParamProblems(effect, path)) problems.push(`card "${def.id}": ${problem}`);
    }
  }
  if (problems.length > 0) throw new CardLoadError(problems);
}

/**
 * What each custom effect handler needs in its params (§5.5): a problem for
 * each param it can't run with. Handlers not listed take none, and an
 * unknown handler does nothing, so neither is checked.
 */
const CUSTOM_HANDLER_PARAMS: Readonly<Record<string, (params: Record<string, unknown>, path: string) => string[]>> = {
  pullAgainIfType: (params, path) => cardTypeProblems(params, path),
  pullPlayIfType: (params, path) => cardTypeProblems(params, path),
  drawRevealThen: (params, path) => [
    ...(Number.isInteger(params.count) && (params.count as number) > 0 ? [] : [`field "${path}.params.count": must be a whole number above 0`]),
    ...cardTypeProblems(params, path),
    ...(typeof params.then === "string" && Object.hasOwn(REVEAL_THEN, params.then)
      ? []
      : [`field "${path}.params.then": must be one of ${Object.keys(REVEAL_THEN).map((t) => `"${t}"`).join(", ")}`]),
  ],
  discardUpToThenDestroyEach: (params, path) =>
    Number.isInteger(params.max) && (params.max as number) > 0 ? [] : [`field "${path}.params.max": must be a whole number above 0`],
  pullThenVictimMayDraw: (params, path) =>
    Number.isInteger(params.count) && (params.count as number) > 0 ? [] : [`field "${path}.params.count": must be a whole number above 0`],
  pullThenDiscardOneOfThem: (params, path) =>
    Number.isInteger(params.count) && (params.count as number) > 0 ? [] : [`field "${path}.params.count": must be a whole number above 0`],
  lookTopTakeOne: (params, path) =>
    Number.isInteger(params.count) && (params.count as number) > 0 ? [] : [`field "${path}.params.count": must be a whole number above 0`],
  drawUntilHandSize: (params, path) =>
    Number.isInteger(params.size) && (params.size as number) > 0 ? [] : [`field "${path}.params.size": must be a whole number above 0`],
  drawPlayIfType: (params, path) => [
    ...(Number.isInteger(params.count) && (params.count as number) > 0 ? [] : [`field "${path}.params.count": must be a whole number above 0`]),
    ...cardTypeProblems(params, path),
    ...(params.thenDraw === undefined || (Number.isInteger(params.thenDraw) && (params.thenDraw as number) > 0)
      ? []
      : [`field "${path}.params.thenDraw": must be a whole number above 0`]),
  ],
  eachOtherWithClass: (params, path) => [
    ...((HERO_CLASSES as readonly unknown[]).includes(params.heroClass)
      ? []
      : [`field "${path}.params.heroClass": must be one of ${HERO_CLASSES.map((c) => `"${c}"`).join(", ")}`]),
    ...((EACH_OTHER_WITH_CLASS_THEN as readonly unknown[]).includes(params.then)
      ? []
      : [`field "${path}.params.then": must be one of ${EACH_OTHER_WITH_CLASS_THEN.map((t) => `"${t}"`).join(", ")}`]),
  ],
  protectParty: (params, path) => [
    ...((PROTECT_AGAINST as readonly unknown[]).includes(params.against)
      ? []
      : [`field "${path}.params.against": must be one of ${PROTECT_AGAINST.map((a) => `"${a}"`).join(", ")}`]),
    ...(params.until === undefined || params.until === "nextTurn" ? [] : [`field "${path}.params.until": must be "nextTurn"`]),
  ],
  rollBonusThisTurn: (params, path) =>
    Number.isInteger(params.value) && (params.value as number) > 0 ? [] : [`field "${path}.params.value": must be a whole number above 0`],
  cannotBeChallenged: (params, path) =>
    params.until === undefined || params.until === "endOfTurn" ? [] : [`field "${path}.params.until": must be "endOfTurn"`],
  doNothing: (params, path) => (Object.keys(params).length === 0 ? [] : [`field "${path}.params": doNothing takes no params`]),
};

/** What `protectParty` can keep a party's heroes safe from, by its `params.against`. */
const PROTECT_AGAINST: readonly ProtectAgainst[] = ["steal", "destroy"];

/** What `eachOtherWithClass` does to each player it affects, by its `params.then`. */
const EACH_OTHER_WITH_CLASS_THEN = ["discard", "pull"] as const;

function cardTypeProblems(params: Record<string, unknown>, path: string): string[] {
  return (CARD_TYPES as readonly unknown[]).includes(params.cardType)
    ? []
    : [`field "${path}.params.cardType": must be one of ${CARD_TYPES.map((t) => `"${t}"`).join(", ")}`];
}

/** DESTROY a Hero card: another player's, chosen by `self`. */
export const DESTROY_A_HERO: Effect = { op: "destroy", target: { owner: "other", chosenBy: "self" } };

/** What `drawRevealThen` does once a card is revealed, by its `params.then`. */
export const REVEAL_THEN: Readonly<Record<string, Effect>> = {
  destroy: DESTROY_A_HERO,
};

/** The problems with the params of each custom op in `effect`, nested ops included; `path` is where `effect` sits. */
function customParamProblems(effect: Effect, path: string): string[] {
  switch (effect.op) {
    case "sequence":
      return effect.steps.flatMap((step, i) => customParamProblems(step, `${path}.steps.${i}`));
    case "choice":
      return effect.options.flatMap((option, i) => customParamProblems(option.effect, `${path}.options.${i}.effect`));
    case "optional":
    case "forEach":
      return customParamProblems(effect.effect, `${path}.effect`);
    case "custom":
      return Object.hasOwn(CUSTOM_HANDLER_PARAMS, effect.handler) ? CUSTOM_HANDLER_PARAMS[effect.handler]!(effect.params ?? {}, path) : [];
    default:
      return [];
  }
}

/** Every effect a card runs, by the field it sits in. */
function effectsOf(def: CardDef): [string, Effect][] {
  const found: [string, Effect][] = [];
  if ("effect" in def && def.effect !== undefined) found.push(["effect", def.effect]);
  if (def.type === "monster") {
    found.push(["penalty", def.penalty]);
    if (def.slayEffect !== undefined) found.push(["slayEffect", def.slayEffect]);
  }
  const [field, passive] = passiveOf(def);
  if (passive?.effect !== undefined) found.push([`${field}.effect`, passive.effect]);
  return found;
}

function passiveOf(def: CardDef): [string, PassiveAbility | undefined] {
  if (def.type === "monster") return ["reward", def.reward];
  if ("passive" in def) return ["passive", def.passive];
  return ["passive", undefined];
}
