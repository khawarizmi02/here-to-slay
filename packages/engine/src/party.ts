import type { HeroFilter } from "@here-to-slay/cards";
import { hasRule, itemHasRule } from "./passives.js";
import { playerState } from "./players.js";
import { heroClass } from "./selectors.js";
import { pushTriggers } from "./stack.js";
import type { CardIndex, CardInstanceId, CardView, GameEvent, GameState, HeroInPlay, PlayerId, ProtectAgainst } from "./types.js";

/** A hero in someone's party. */
export interface OwnedHero {
  owner: PlayerId;
  hero: CardInstanceId;
}

/**
 * Every hero in a party that `filter` allows, seen from `me` (§5.2), in turn
 * order of their owners. Party Leaders are never in a party, so they can
 * never be targeted (§3.8).
 */
export function heroesMatching(defs: CardIndex, state: GameState, me: PlayerId, filter: Omit<HeroFilter, "chosenBy">): OwnedHero[] {
  return state.turnOrder.flatMap((owner) => {
    if (filter.owner === "self" && owner !== me) return [];
    if (filter.owner === "other" && owner === me) return [];
    return playerState(state, owner)
      .party.filter((h) => filter.hasItem === undefined || (h.equippedItem !== null) === filter.hasItem)
      .filter((h) => filter.class === undefined || heroClass(defs, state, h.instanceId) === filter.class)
      .map((h) => ({ owner, hero: h.instanceId }));
  });
}

/**
 * `heroes` without those whose party is protected from `against`, until a
 * turn starts (`protectParty`, §5.5) or for good (the rule
 * `heroesCannotBeDestroyed`, §5.4): they can't be targeted, and effects skip them.
 */
export function unprotected(defs: CardIndex, state: GameState, heroes: OwnedHero[], against: ProtectAgainst): OwnedHero[] {
  return heroes.filter(
    (h) => !playerState(state, h.owner).protectedFrom.includes(against) && !(against === "destroy" && hasRule(defs, state, h.owner, "heroesCannotBeDestroyed")),
  );
}

/**
 * STEAL (§3.8): `hero` leaves `from`'s party for `to`'s, with its item and
 * roll flag as the config says (§3.5, §3.9). `from`'s onHeroLeaveParty
 * passives run, then `to`'s onHeroEnterParty passives.
 */
export function stealHero(defs: CardIndex, state: GameState, to: PlayerId, from: PlayerId, hero: CardInstanceId, events: GameEvent[]): void {
  // The class it left with: its Mask may not come along.
  const ctx = { heroClass: heroClass(defs, state, hero) };
  const moved = removeHero(state, from, hero);
  const item = moved.equippedItem;
  if (item !== null && !state.config.itemFollowsStolenHero) {
    moved.equippedItem = null;
    state.discardPile.push(item);
  }
  if (!state.config.rollFlagFollowsHero) moved.rolledThisTurn = false;
  playerState(state, to).party.push(moved);
  events.push({ type: "HERO_STOLEN", player: to, from, hero: view(state, hero), item: moved.equippedItem === null ? null : view(state, moved.equippedItem) });
  if (item !== null && moved.equippedItem === null) events.push({ type: "ITEM_DISCARDED", player: from, item: view(state, item) });
  pushTriggers(defs, state, to, "onHeroEnterParty", ctx);
  pushTriggers(defs, state, from, "onHeroLeaveParty", { ...ctx, target: hero, owner: from, how: "stolen" });
}

/**
 * `hero` moves from `from`'s party to `to`'s without being stolen (the custom
 * handler "stealAndSwapSelf", §5.5). Its item always comes with it, and its
 * roll flag as the config says (§3.5). `from`'s onHeroLeaveParty passives
 * run, then `to`'s onHeroEnterParty passives.
 */
export function moveHero(defs: CardIndex, state: GameState, from: PlayerId, to: PlayerId, hero: CardInstanceId, events: GameEvent[]): void {
  const ctx = { heroClass: heroClass(defs, state, hero) };
  const moved = removeHero(state, from, hero);
  if (!state.config.rollFlagFollowsHero) moved.rolledThisTurn = false;
  playerState(state, to).party.push(moved);
  events.push({ type: "HERO_MOVED", player: from, to, hero: view(state, hero), item: moved.equippedItem === null ? null : view(state, moved.equippedItem) });
  pushTriggers(defs, state, to, "onHeroEnterParty", ctx);
  pushTriggers(defs, state, from, "onHeroLeaveParty", { ...ctx, target: hero, owner: from, how: "moved" });
}

/**
 * DESTROY or SACRIFICE (§3.8): `hero` leaves `owner`'s party for the discard
 * pile, and its item goes too, the item on top, unless `itemTo` names the
 * player whose hand it goes to instead. `owner`'s onHeroLeaveParty passives
 * run. If the item sets the rule `discardItemInsteadOfHero` (§5.4), only the
 * item is discarded: the hero stays, and nothing was destroyed or sacrificed.
 */
export function discardHero(
  defs: CardIndex,
  state: GameState,
  how: "HERO_DESTROYED" | "HERO_SACRIFICED",
  by: PlayerId,
  owner: PlayerId,
  hero: CardInstanceId,
  events: GameEvent[],
  itemTo?: PlayerId,
): void {
  if (itemHasRule(defs, state, owner, hero, "discardItemInsteadOfHero")) {
    const saved = playerState(state, owner).party.find((h) => h.instanceId === hero)!;
    const item = saved.equippedItem!;
    saved.equippedItem = null;
    state.discardPile.push(item);
    events.push({ type: "ITEM_DISCARDED", player: owner, item: view(state, item), savedHero: view(state, hero) });
    return;
  }
  const ctx = { heroClass: heroClass(defs, state, hero), target: hero, owner, how: how === "HERO_DESTROYED" ? ("destroyed" as const) : ("sacrificed" as const) };
  const gone = removeHero(state, owner, hero);
  state.discardPile.push(hero);
  if (gone.equippedItem !== null) (itemTo === undefined ? state.discardPile : playerState(state, itemTo).hand).push(gone.equippedItem);
  const item = gone.equippedItem === null ? null : view(state, gone.equippedItem);
  const kept = item !== null && itemTo !== undefined ? { itemTo } : {};
  if (how === "HERO_DESTROYED") events.push({ type: how, player: by, owner, hero: view(state, hero), item, ...kept });
  else events.push({ type: how, player: owner, hero: view(state, hero), item });
  pushTriggers(defs, state, owner, "onHeroLeaveParty", ctx);
}

function removeHero(state: GameState, owner: PlayerId, hero: CardInstanceId): HeroInPlay {
  const p = playerState(state, owner);
  const at = p.party.findIndex((h) => h.instanceId === hero);
  if (at < 0) throw new Error(`${hero} is not in ${owner}'s party`);
  return p.party.splice(at, 1)[0]!;
}

function view(state: GameState, card: CardInstanceId): CardView {
  return { id: card, def: state.cards[card]! };
}
