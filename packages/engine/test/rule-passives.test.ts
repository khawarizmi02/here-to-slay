import { CardLoadError, loadCardDefs, type Effect } from "@here-to-slay/cards";
import { describe, expect, it } from "vitest";
import { createEasyBot, createRoomEngine, type GameState } from "../src/index.js";
import { act, answer, awaiting, decision, defsWith, engineWith, equip, give, hand, inParty, party, passAll, rollHero, start, type Engine } from "./scenario.js";

/** A monster whose reward is the rule `handler`. Made up: no real card data. */
const ruleMonster = (handler: string) => ({
  id: "monster_rule",
  type: "monster",
  name: "Rule monster",
  text: "",
  copies: 1,
  requirement: { kind: "none" },
  slayAt: 8,
  defeatAt: 4,
  penalty: { op: "discard", who: "self", amount: 1, chosenBy: "self" },
  reward: { hook: "rule", handler },
});

const SEAL = { id: "cursed_seal", type: "cursedItem", name: "Seal", text: "", copies: 1, passive: { hook: "rule", handler: "sealHeroEffect" } };
const DECOY = { id: "item_decoy", type: "item", name: "Stand-in", text: "", copies: 1, passive: { hook: "rule", handler: "discardItemInsteadOfHero" } };
const CURSE = { id: "cursed_plain", type: "cursedItem", name: "Curse", text: "", copies: 1 };
const MAGIC = { id: "magic_draw", type: "magic", name: "Draw", text: "", copies: 1, effect: { op: "draw", who: "self", amount: 1 } };

/** `player` has slain the rule monster. */
function slain(state: GameState, player: string): GameState {
  state.monsterDeck = state.monsterDeck.filter((m) => m !== "monster_rule#0");
  state.activeMonsters = state.activeMonsters.filter((m) => m !== "monster_rule#0");
  state.players.find((p) => p.id === player)!.slainMonsters.push("monster_rule#0");
  return state;
}

const ids = (state: GameState, player: string) => party(state, player).map((h) => h.instanceId);

describe("loading a rule passive", () => {
  const load = (reward: object) => () => createRoomEngine(loadCardDefs([{ ...ruleMonster("heroesCannotBeDestroyed"), reward }]));

  it("accepts a rule on the rule hook", () => {
    expect(load({ hook: "rule", handler: "heroesCannotBeDestroyed" })).not.toThrow(/reward/);
  });

  it("fails loudly for a rule that names no handler, or one that is no rule", () => {
    expect(load({ hook: "rule" })).toThrow(CardLoadError);
    expect(load({ hook: "rule", handler: "noSuchRule" })).toThrow(/field "reward.handler": unknown rule "noSuchRule"/);
    expect(load({ hook: "rule", handler: "challengerDiscards" })).toThrow(/unknown rule "challengerDiscards"/);
  });

  it("fails loudly for a rule on any other hook, where it would do nothing", () => {
    expect(load({ hook: "modifyRollTotal", handler: "heroesCannotBeDestroyed" })).toThrow(/"heroesCannotBeDestroyed" is a rule: it needs the "rule" hook/);
  });
});

describe("heroesCannotBeDestroyed", () => {
  const LOSSES: Record<string, Effect> = {
    destroyer: { op: "destroy", target: { owner: "other", chosenBy: "self" } },
    anyone: { op: "destroy", target: { owner: "any", chosenBy: "self" } },
    sacrificer: { op: "sacrifice", who: { choose: "other" }, amount: 1 },
    robber: { op: "steal", from: { choose: "other" }, target: { owner: "other", chosenBy: "self" } },
    keeper: { op: "custom", handler: "destroyKeepItem" },
  };
  const engine = () => engineWith(LOSSES, 0, [ruleMonster("heroesCannotBeDestroyed")]);
  const destroyed = (r: { events: { type: string }[] }) => r.events.some((ev) => ev.type === "HERO_DESTROYED");

  it("leaves the slayer's heroes out of the targets, and destroys nothing when there are no others", () => {
    for (const hero of ["destroyer", "keeper"]) {
      const e = engine();
      const r = rollHero(e, inParty(slain(start(e), "p2"), "p2", "hero_bard#0"), hero);
      expect(destroyed(r)).toBe(false);
      expect(ids(r.state, "p2")).toEqual(["hero_bard#0"]);
      expect(r.state.pendingDecision).toBeNull();
      expect(r.state.stack).toEqual([]);
    }
  });

  it("still lets other players' heroes be destroyed", () => {
    const e = engine();
    const r = rollHero(e, inParty(inParty(slain(start(e), "p2"), "p2", "hero_bard#0"), "p3", "hero_thief#0"), "destroyer");
    expect(ids(r.state, "p2")).toEqual(["hero_bard#0"]);
    expect(r.state.discardPile).toContain("hero_thief#0");
  });

  it("keeps the slayer from destroying their own heroes too", () => {
    const e = engine();
    const r = rollHero(e, inParty(slain(start(e), "p1"), "p1", "hero_bard#0"), "anyone");
    expect(destroyed(r)).toBe(false);
    expect(ids(r.state, "p1")).toEqual(["hero_bard#0", "hero_anyone#0"]);
  });

  it("doesn't stop a sacrifice or a steal", () => {
    for (const [hero, event] of [["sacrificer", "HERO_SACRIFICED"], ["robber", "HERO_STOLEN"]] as const) {
      const e = engine();
      const r = rollHero(e, inParty(slain(start(e, {}, 2), "p2"), "p2", "hero_bard#0"), hero);
      expect(r.events.map((ev) => ev.type)).toContain(event);
      expect(ids(r.state, "p2")).toEqual([]);
    }
  });
});

describe("itemsCannotBeChallenged", () => {
  const engine = () => engineWith({}, 0, [ruleMonster("itemsCannotBeChallenged"), CURSE, MAGIC]);
  /** p1 has a hero, and the cards to play; p2 holds a Challenge. */
  const ready = (e: Engine, slayer: string, ...cards: string[]) =>
    give(give(inParty(slain(start(e, { freeRollOnHeroPlay: false }), slayer), "p1", "hero_bard#0"), "p1", ...cards), "p2", "challenge#0");

  it("puts the slayer's items, Cursed or not, into play with no Challenge Window", () => {
    for (const card of ["item_plain#0", "cursed_plain#0"]) {
      const e = engine();
      const r = act(e, ready(e, "p1", card), { type: "PLAY_ITEM", player: "p1", card, targetHero: "hero_bard#0" });
      expect(r.events.some((ev) => ev.type === "CHALLENGE_WINDOW_OPENED")).toBe(false);
      expect(party(r.state, "p1")[0]!.equippedItem).toBe(card);
      expect(r.state.stack).toEqual([]);
    }
  });

  it("leaves the slayer's Heroes and Magic cards open to Challenges", () => {
    const e = engine();
    const state = ready(e, "p1", "hero_thief#0", "magic_draw#0");
    expect(awaiting(e, act(e, state, { type: "PLAY_HERO", player: "p1", card: "hero_thief#0" }).state)).toEqual(["p2", "p3"]);
    expect(awaiting(e, act(e, state, { type: "PLAY_MAGIC", player: "p1", card: "magic_draw#0" }).state)).toEqual(["p2", "p3"]);
  });

  it("does nothing for another player's items", () => {
    const e = engine();
    const r = act(e, ready(e, "p2", "item_plain#0"), { type: "PLAY_ITEM", player: "p1", card: "item_plain#0", targetHero: "hero_bard#0" });
    expect(awaiting(e, r.state)).toEqual(["p2", "p3"]);
  });
});

describe("sealHeroEffect", () => {
  const engine = () =>
    engineWith({ roller: { op: "custom", handler: "rollHero" }, taker: { op: "custom", handler: "stealThenRollIt" } }, 0, [SEAL]);
  const rollable = (e: Engine, state: GameState) =>
    e.getPlayerView(state, "p1").legalActions.flatMap((a) => (a.type === "ROLL_HERO_EFFECT" ? [a.hero] : []));

  it("keeps the hero wearing it from being rolled for, and says why", () => {
    const e = engine();
    const state = equip(inParty(start(e), "p1", "hero_bard#0", "hero_thief#0"), "hero_bard#0", "cursed_seal#0");
    expect(rollable(e, state)).toEqual(["hero_thief#0"]);
    expect(e.getPlayerView(state, "p1").blockedActions).toContainEqual({ type: "ROLL_HERO_EFFECT", subject: "hero_bard#0", reason: "Its item stops its effect" });
    expect(e.applyAction(state, { type: "ROLL_HERO_EFFECT", player: "p1", hero: "hero_bard#0" }).ok).toBe(false);
  });

  it("lets the hero roll again once the item is gone", () => {
    const e = engine();
    const state = equip(inParty(start(e), "p1", "hero_bard#0"), "hero_bard#0", "cursed_seal#0");
    party(state, "p1")[0]!.equippedItem = null;
    expect(rollable(e, state)).toEqual(["hero_bard#0"]);
  });

  it("keeps an effect that rolls for a hero from picking it", () => {
    const e = engine();
    const state = equip(inParty(start(e), "p1", "hero_bard#0", "hero_thief#0", "hero_fighter#0"), "hero_bard#0", "cursed_seal#0");
    const r = rollHero(e, state, "roller");
    expect(decision(r.state).options.map((o) => o.id)).toEqual(["hero_fighter#0", "hero_thief#0"]);
  });

  it("stays on a stolen hero, which then isn't rolled", () => {
    const e = engine();
    const state = equip(inParty(start(e, { itemFollowsStolenHero: true }, 2), "p2", "hero_bard#0"), "hero_bard#0", "cursed_seal#0");
    const r = rollHero(e, state, "taker");
    expect(ids(r.state, "p1")).toContain("hero_bard#0");
    expect(r.events.filter((ev) => ev.type === "DICE_ROLLED")).toHaveLength(1);
    expect(r.state.stack).toEqual([]);
  });

  it("offers no free roll for a hero sealed as it enters the party", () => {
    const onEntry = {
      ...ruleMonster(""),
      reward: { hook: "onHeroEnterParty", effect: { op: "playFromHand", who: "self", filter: { types: ["cursedItem"] }, free: true } },
    };
    const e = engineWith({}, 0, [SEAL, onEntry]);
    const state = give(slain(start(e, { freeRollOnHeroPlay: true }), "p1"), "p1", "hero_bard#0", "cursed_seal#0");
    const opened = act(e, state, { type: "PLAY_HERO", player: "p1", card: "hero_bard#0" });
    // The passive plays the only Cursed Item on the only hero, with nothing to pick.
    const sealed = passAll(e, opened.state);
    expect(party(sealed.state, "p1")[0]).toMatchObject({ instanceId: "hero_bard#0", equippedItem: "cursed_seal#0" });
    expect(sealed.state.pendingDecision).toBeNull();
    expect(sealed.state.stack).toEqual([]);
  });
});

describe("discardItemInsteadOfHero", () => {
  const LOSSES: Record<string, Effect> = {
    destroyer: { op: "destroy", target: { owner: "other", chosenBy: "self" } },
    keeper: { op: "custom", handler: "destroyKeepItem" },
    sacrificer: { op: "sacrifice", who: { choose: "other" }, amount: 1 },
    double: { op: "sacrifice", who: { choose: "other" }, amount: 2 },
    robber: { op: "steal", from: { choose: "other" }, target: { owner: "other", chosenBy: "self" } },
  };
  const engine = (...extra: unknown[]) => engineWith(LOSSES, 0, [DECOY, ...extra]);
  /** p2's bard wears the item; `others` are in p2's party too. */
  const worn = (e: Engine, ...others: string[]) => equip(inParty(start(e, {}, 2), "p2", "hero_bard#0", ...others), "hero_bard#0", "item_decoy#0");
  const lost = (r: { events: { type: string }[] }) => r.events.filter((ev) => ev.type === "HERO_DESTROYED" || ev.type === "HERO_SACRIFICED");

  it("goes to the discard pile when its hero would be destroyed or sacrificed, and the hero stays", () => {
    // "keeper" would take the item of a hero it destroys, but it destroys none here.
    for (const hero of ["destroyer", "keeper", "sacrificer"]) {
      const e = engine();
      const r = rollHero(e, worn(e), hero);
      expect(party(r.state, "p2")).toEqual([{ instanceId: "hero_bard#0", equippedItem: null, rolledThisTurn: false }]);
      expect(r.state.discardPile).toContain("item_decoy#0");
      expect(r.state.discardPile).not.toContain("hero_bard#0");
      expect(lost(r)).toEqual([]);
      expect(r.events).toContainEqual({
        type: "ITEM_DISCARDED",
        player: "p2",
        item: { id: "item_decoy#0", def: "item_decoy" },
        savedHero: { id: "hero_bard#0", def: "hero_bard" },
      });
      expect(r.state.pendingDecision).toBeNull();
      expect(r.state.stack).toEqual([]);
    }
  });

  it("saves its hero only once", () => {
    const e = engine();
    const first = rollHero(e, worn(e), "destroyer");
    const second = rollHero(e, first.state, "sacrificer");
    expect(ids(second.state, "p2")).toEqual([]);
    expect(lost(second)).toHaveLength(1);
  });

  it("saves no other hero in the party", () => {
    const e = engine();
    const asked = rollHero(e, worn(e, "hero_thief#0"), "destroyer");
    const r = answer(e, asked.state, "hero_thief#0");
    expect(party(r.state, "p2")).toEqual([{ instanceId: "hero_bard#0", equippedItem: "item_decoy#0", rolledThisTurn: false }]);
    expect(r.state.discardPile).toContain("hero_thief#0");
  });

  it("doesn't make the hero it saved pay again for the same sacrifice", () => {
    const e = engine();
    const alone = rollHero(e, worn(e), "double");
    expect(ids(alone.state, "p2")).toEqual(["hero_bard#0"]);
    expect(alone.state.stack).toEqual([]);

    const two = engine();
    const asked = rollHero(two, worn(two, "hero_thief#0"), "double");
    const r = answer(two, asked.state, "hero_bard#0");
    expect(ids(r.state, "p2")).toEqual(["hero_bard#0"]);
    expect(lost(r)).toHaveLength(1);
    expect(r.state.stack).toEqual([]);
  });

  it("doesn't stop a steal", () => {
    const e = engine();
    const r = rollHero(e, worn(e), "robber");
    expect(ids(r.state, "p1")).toContain("hero_bard#0");
    expect(r.events.map((ev) => ev.type)).toContain("HERO_STOLEN");
  });

  it("runs no passive for a hero leaving the party, as none left", () => {
    const onLeave = { ...ruleMonster(""), reward: { hook: "onHeroLeaveParty", effect: { op: "draw", who: "self", amount: 1 } } };
    const e = engine(onLeave);
    const state = slain(worn(e), "p2");
    const before = hand(state, "p2").length;
    const r = rollHero(e, state, "destroyer");
    expect(hand(r.state, "p2")).toHaveLength(before);
  });
});

describe("spendApToPull", () => {
  const engine = () => engineWith({}, 0, [ruleMonster("spendApToPull")]);
  const pull = { type: "PULL_CARD", player: "p1" } as const;
  const legal = (e: Engine, state: GameState) => e.getLegalActions(state, "p1").filter((a) => a.type === "PULL_CARD");
  const blocked = (e: Engine, state: GameState) => e.getPlayerView(state, "p1").blockedActions.filter((b) => b.type === "PULL_CARD");

  it("spends 1 AP to pull a card at random from a player the slayer picks", () => {
    const e = engine();
    const state = slain(start(e), "p1");
    expect(legal(e, state)).toEqual([pull]);
    const before = [...hand(state, "p2")];
    const asked = act(e, state, pull).state;
    expect(asked.actionPoints).toBe(2);
    expect(decision(asked).player).toBe("p1");
    expect(decision(asked).options.map((o) => o.id)).toEqual(["p2", "p3"]);
    const r = answer(e, asked, "p2");
    const pulled = r.events.find((ev) => ev.type === "CARD_PULLED");
    expect(pulled).toMatchObject({ player: "p1", from: "p2" });
    const card = (pulled as { card: { id: string } }).card.id;
    expect(before).toContain(card);
    expect(hand(r.state, "p1")).toContain(card);
    expect(hand(r.state, "p2")).toHaveLength(before.length - 1);
    expect(r.state.stack).toEqual([]);
    expect(r.state.phase).toEqual({ kind: "action" });
  });

  it("is once per turn, and comes back on the slayer's next turn", () => {
    const e = engine();
    let state = answer(e, act(e, slain(start(e), "p1"), pull).state, "p2").state;
    expect(legal(e, state)).toEqual([]);
    expect(blocked(e, state)).toEqual([{ type: "PULL_CARD", reason: "Already pulled this turn" }]);
    for (const player of ["p1", "p2", "p3"]) state = act(e, state, { type: "END_TURN", player }).state;
    expect(state.activePlayer).toBe("p1");
    expect(legal(e, state)).toEqual([pull]);
  });

  it("is blocked when no other player has cards in hand", () => {
    const e = engine();
    const state = slain(start(e), "p1");
    for (const p of state.players) if (p.id !== "p1") p.hand = [];
    expect(legal(e, state)).toEqual([]);
    expect(blocked(e, state)).toEqual([{ type: "PULL_CARD", reason: "No other player has cards" }]);
  });

  it("is no action at all for a player without the rule", () => {
    const e = engine();
    const state = slain(start(e), "p2");
    expect(legal(e, state)).toEqual([]);
    expect(blocked(e, state)).toEqual([]);
    expect(e.applyAction(state, pull).ok).toBe(false);
  });

  it("is taken by the easy bot before a draw", () => {
    const e = engine();
    const state = slain(start(e), "p1");
    const bot = createEasyBot(defsWith({}, 0, [ruleMonster("spendApToPull")]), () => 0.5);
    const legalNow = e.getLegalActions(state, "p1").filter((a) => a.type === "PULL_CARD" || a.type === "DRAW_CARD" || a.type === "END_TURN");
    expect(bot.chooseAction(e.getPlayerView(state, "p1") as never, legalNow)).toEqual(pull);
  });
});
