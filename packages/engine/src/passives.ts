import type { CostedAction, PassiveAbility } from "@here-to-slay/cards";
import { playerState } from "./players.js";
import type { CardIndex, CardInstanceId, GameState, HookContext, PlayerId } from "./types.js";

export type { HookContext };

/** A passive, with the card that grants it. */
export interface SourcedPassive {
  passive: PassiveAbility;
  source: CardInstanceId;
}

/**
 * Every passive `player` has at `hook` (TECHNICAL_DESIGN.md §5.4), with the
 * card it comes from: their Party Leader's, then the items on their heroes in
 * party order, then their slain monsters' rewards in the order they were
 * slain. An item counts for a roll only when its hero is the one rolling, so
 * never for a Challenge roll, which no hero makes.
 */
export function passiveSourcesAt(
  defs: CardIndex,
  state: GameState,
  player: PlayerId,
  hook: PassiveAbility["hook"],
  ctx: HookContext = {},
): SourcedPassive[] {
  const p = playerState(state, player);
  const found: SourcedPassive[] = [];
  const add = (source: CardInstanceId | null) => {
    if (source === null) return;
    const def = defs.get(state.cards[source]!)!;
    const passive = def.type === "monster" ? def.reward : "passive" in def ? def.passive : undefined;
    if (passive?.hook === hook && matches(passive, ctx)) found.push({ passive, source });
  };
  add(p.leader);
  if (ctx.rollKind !== "challenge") for (const hero of p.party) if (ctx.hero === undefined || ctx.hero === hero.instanceId) add(hero.equippedItem);
  for (const monster of p.slainMonsters) add(monster);
  return found;
}

/** The passives of `passiveSourcesAt`, without their cards. */
export function passivesAt(
  defs: CardIndex,
  state: GameState,
  player: PlayerId,
  hook: PassiveAbility["hook"],
  ctx: HookContext = {},
): PassiveAbility[] {
  return passiveSourcesAt(defs, state, player, hook, ctx).map((s) => s.passive);
}

function matches(passive: PassiveAbility, ctx: HookContext): boolean {
  const condition = passive.condition ?? {};
  return Object.entries(condition).every(([key, value]) => ctx[key as keyof HookContext] === value);
}

/**
 * The standing rules a passive at the "rule" hook can name as its handler
 * (§5.4). They never run: the code that picks a target, opens a Challenge
 * Window, offers a roll or discards a hero asks `hasRule` or `itemHasRule`.
 */
export const RULES = ["heroesCannotBeDestroyed", "itemsCannotBeChallenged", "sealHeroEffect", "discardItemInsteadOfHero", "spendApToPull"] as const;
export type Rule = (typeof RULES)[number];

/** Whether `player` has a passive that sets `rule`. With `ctx.hero`, items count only when that hero wears them. */
export function hasRule(defs: CardIndex, state: GameState, player: PlayerId, rule: Rule, ctx: HookContext = {}): boolean {
  return passivesAt(defs, state, player, "rule", ctx).some((p) => p.handler === rule);
}

/** Whether the item `hero` wears, in `owner`'s party, sets `rule`. */
export function itemHasRule(defs: CardIndex, state: GameState, owner: PlayerId, hero: CardInstanceId, rule: Rule): boolean {
  const item = playerState(state, owner).party.find((h) => h.instanceId === hero)?.equippedItem;
  return item != null && passiveSourcesAt(defs, state, owner, "rule", { hero }).some((s) => s.source === item && s.passive.handler === rule);
}

/** The sum of `value` over every passive at a "modify" hook. */
function modifierTotal(defs: CardIndex, state: GameState, player: PlayerId, hook: PassiveAbility["hook"], ctx: HookContext = {}): number {
  return passivesAt(defs, state, player, hook, ctx).reduce((sum, p) => sum + (p.value ?? 0), 0);
}

/** The AP `action` costs `player` (§3.5), after `modifyActionCost` passives. Never below 0. */
export function actionCost(defs: CardIndex, state: GameState, player: PlayerId, action: CostedAction): number {
  return Math.max(0, BASE_COST[action] + modifierTotal(defs, state, player, "modifyActionCost", { action }));
}

const BASE_COST: Record<CostedAction, number> = {
  DRAW_CARD: 1,
  PLAY_HERO: 1,
  PLAY_ITEM: 1,
  PLAY_MAGIC: 1,
  ROLL_HERO_EFFECT: 1,
  ATTACK_MONSTER: 2,
  DISCARD_AND_REDRAW: 3,
  PULL_CARD: 1,
};

/**
 * What `player`'s roll gets on top of the dice (§4.4 `getRollBonus`): the
 * sum of their passives' matching `modifyRollTotal` values, plus any
 * `rollBonusThisTurn` (§5.5) they have this turn.
 */
export function rollBonus(defs: CardIndex, state: GameState, player: PlayerId, ctx: HookContext): number {
  return modifierTotal(defs, state, player, "modifyRollTotal", ctx) + state.players.find((p) => p.id === player)!.rollBonusThisTurn;
}

/** `player`'s hand limit (§3.4), after `modifyHandLimit` passives. Never below 0. */
export function handLimit(defs: CardIndex, state: GameState, player: PlayerId): number {
  return Math.max(0, state.config.handLimit + modifierTotal(defs, state, player, "modifyHandLimit"));
}
