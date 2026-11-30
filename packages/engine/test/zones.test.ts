import { CardLoadError, type Effect, type HeroFilter, type PlayerRef } from "@here-to-slay/cards";
import { createRoomEngine, type GameEvent, type GameState } from "../src/index.js";
import { describe, expect, it } from "vitest";
import { act, answer, awaiting, decision, defsWith, dice, engineWith, equip, give, hand, inParty, leader, party, passAll, passWindow, roll, rollHero, start } from "./scenario.js";

const steal = (target: Partial<HeroFilter> = {}, from: PlayerRef = { choose: "otherWithHeroes" }): Effect => ({
  op: "steal",
  from,
  target: { owner: "other", chosenBy: "self", ...target },
});

describe("steal", () => {
  it("the controller picks a player, then one of their heroes, which joins the controller's party", () => {
    const e = engineWith({ snatch: steal() });
    const state = inParty(inParty(start(e), "p2", "hero_bard#0", "hero_fighter#0"), "p3", "hero_ranger#0");
    let s = rollHero(e, state, "snatch").state;
    expect(decision(s)).toMatchObject({ player: "p1", kind: "choosePlayer" });
    expect(decision(s).options).toEqual([{ id: "p2" }, { id: "p3" }]);

    s = answer(e, s, "p2").state;
    const d = decision(s);
    expect(d).toMatchObject({ player: "p1", kind: "chooseHero", prompt: "Choose a hero to steal", discard: false });
    expect(d.options).toEqual([
      { id: "hero_bard#0", def: "hero_bard" },
      { id: "hero_fighter#0", def: "hero_fighter" },
    ]);

    const r = answer(e, s, "hero_fighter#0");
    expect(party(r.state, "p2").map((h) => h.instanceId)).toEqual(["hero_bard#0"]);
    expect(party(r.state, "p1").map((h) => h.instanceId)).toEqual(["hero_snatch#0", "hero_fighter#0"]);
    expect(r.events).toEqual([
      { type: "HERO_STOLEN", player: "p1", from: "p2", hero: { id: "hero_fighter#0", def: "hero_fighter" }, item: null },
    ]);
    expect(r.state.phase).toEqual({ kind: "action" });
  });

  it("the item moves with the stolen hero, and so does its roll flag", () => {
    const e = engineWith({ snatch: steal() });
    const state = equip(inParty(start(e), "p2", "hero_bard#0"), "hero_bard#0", "item_plain#0");
    party(state, "p2")[0]!.rolledThisTurn = true;
    const r = rollHero(e, state, "snatch");
    expect(r.events.at(-1)).toEqual({
      type: "HERO_STOLEN",
      player: "p1",
      from: "p2",
      hero: { id: "hero_bard#0", def: "hero_bard" },
      item: { id: "item_plain#0", def: "item_plain" },
    });
    expect(party(r.state, "p1")[1]).toEqual({ instanceId: "hero_bard#0", equippedItem: "item_plain#0", rolledThisTurn: true });
    expect(e.getLegalActions(r.state, "p1")).not.toContainEqual({ type: "ROLL_HERO_EFFECT", player: "p1", hero: "hero_bard#0" });
  });

  it("with itemFollowsStolenHero off, the item goes to the discard pile instead", () => {
    const e = engineWith({ snatch: steal() });
    const state = equip(inParty(start(e, { itemFollowsStolenHero: false }), "p2", "hero_bard#0"), "hero_bard#0", "item_plain#0");
    const r = rollHero(e, state, "snatch");
    expect(r.events.slice(-2)).toEqual([
      { type: "HERO_STOLEN", player: "p1", from: "p2", hero: { id: "hero_bard#0", def: "hero_bard" }, item: null },
      { type: "ITEM_DISCARDED", player: "p2", item: { id: "item_plain#0", def: "item_plain" } },
    ]);
    expect(party(r.state, "p1")[1]!.equippedItem).toBeNull();
    expect(r.state.discardPile.at(-1)).toBe("item_plain#0");
  });

  it("with rollFlagFollowsHero off, the new owner may roll the stolen hero this turn", () => {
    const e = engineWith({ snatch: steal() });
    const state = inParty(start(e, { rollFlagFollowsHero: false }), "p2", "hero_bard#0");
    party(state, "p2")[0]!.rolledThisTurn = true;
    const r = rollHero(e, state, "snatch");
    expect(party(r.state, "p1")[1]!.rolledThisTurn).toBe(false);
    expect(e.getLegalActions(r.state, "p1")).toContainEqual({ type: "ROLL_HERO_EFFECT", player: "p1", hero: "hero_bard#0" });
  });

  it("only offers heroes the filter allows, the Mask's class counting", () => {
    const e = engineWith({ snatch: steal({ class: "thief" }) });
    const state = equip(inParty(start(e), "p2", "hero_bard#0", "hero_fighter#0", "hero_thief#0"), "hero_bard#0", "item_mask_thief#0");
    const d = decision(rollHero(e, state, "snatch").state);
    expect(d.options.map((o) => o.id)).toEqual(["hero_bard#0", "hero_thief#0"]);

    const withItem = engineWith({ snatch: steal({ hasItem: true }) });
    const s2 = equip(inParty(start(withItem), "p2", "hero_bard#0", "hero_fighter#0"), "hero_fighter#0", "item_plain#0");
    const r = rollHero(withItem, s2, "snatch");
    // One hero fits, so it is taken without asking.
    expect(r.events.at(-1)).toMatchObject({ type: "HERO_STOLEN", hero: { id: "hero_fighter#0" } });
  });

  it("with chosenBy owner, the hero's owner picks which one they lose, as a discard Decision", () => {
    // Each other player steals from the active player, p1.
    const all = engineWith({ snatch: { op: "forEach", players: "other", effect: steal({ chosenBy: "owner" }, "activePlayer") } });
    const state = inParty(start(all), "p1", "hero_bard#0");
    let s = rollHero(all, state, "snatch").state;
    const d = decision(s);
    expect(d).toMatchObject({ player: "p1", kind: "chooseHero", discard: true });
    expect(d.options.map((o) => o.id)).toEqual(["hero_bard#0", "hero_snatch#0"]);
    s = answer(all, s, "hero_bard#0").state;
    // p3 takes the last one: one option, so p1 isn't asked.
    expect(party(s, "p2").map((h) => h.instanceId)).toEqual(["hero_bard#0"]);
    expect(party(s, "p3").map((h) => h.instanceId)).toEqual(["hero_snatch#0"]);
    expect(party(s, "p1")).toEqual([]);
    expect(s.pendingDecision).toBeNull();
  });

  it("only offers players who have a hero the filter allows", () => {
    const e = engineWith({ snatch: steal({ hasItem: true }) });
    const state = inParty(inParty(start(e, {}, 4), "p2", "hero_bard#0"), "p3", "hero_fighter#0", "hero_ranger#0");
    inParty(state, "p4", "hero_guardian#0");
    equip(equip(state, "hero_fighter#0", "item_plain#0"), "hero_guardian#0", "item_plain#1");
    const d = decision(rollHero(e, state, "snatch").state);
    expect(d).toMatchObject({ kind: "choosePlayer", options: [{ id: "p3" }, { id: "p4" }] });

    // With one such player, nobody is asked whom.
    party(state, "p4")[0]!.equippedItem = null;
    state.discardPile.push("item_plain#1");
    const r = rollHero(e, state, "snatch");
    expect(r.events.at(-1)).toMatchObject({ type: "HERO_STOLEN", from: "p3", hero: { id: "hero_fighter#0" } });
  });

  it("does nothing when there is no hero to steal", () => {
    const e = engineWith({ snatch: steal() });
    const r = rollHero(e, start(e), "snatch");
    expect(r.events.map((ev) => ev.type)).toEqual(["DICE_ROLLED", "ROLL_RESOLVED"]);
    expect(r.state.pendingDecision).toBeNull();
    expect(r.state.phase).toEqual({ kind: "action" });

    // A chosen player whose heroes don't fit the filter is no target either.
    const picky = engineWith({ snatch: steal({ class: "ranger" }) });
    const s = rollHero(picky, inParty(start(picky), "p2", "hero_bard#0"), "snatch");
    expect(s.events.map((ev) => ev.type)).toEqual(["DICE_ROLLED", "ROLL_RESOLVED"]);
    expect(party(s.state, "p2")).toHaveLength(1);
  });

  it("never steals the stealer's own hero, or a Party Leader", () => {
    const e = engineWith({ snatch: steal({ owner: "any" }, "self") });
    const r = rollHero(e, start(e), "snatch");
    expect(r.events.map((ev) => ev.type)).toEqual(["DICE_ROLLED", "ROLL_RESOLVED"]);
    expect(r.state.players.map((p) => p.leader)).toEqual(start(e).players.map((p) => p.leader));
  });
});


const destroy = (target: Partial<HeroFilter> = {}): Effect => ({ op: "destroy", target: { owner: "other", chosenBy: "self", ...target } });

describe("destroy", () => {
  it("the controller picks any other player's hero; it and its item go to the discard pile", () => {
    const e = engineWith({ smash: destroy() });
    const state = equip(inParty(inParty(start(e), "p2", "hero_bard#0"), "p3", "hero_fighter#0"), "hero_fighter#0", "item_plain#0");
    const s = rollHero(e, state, "smash").state;
    const d = decision(s);
    expect(d).toMatchObject({ player: "p1", kind: "chooseHero", prompt: "Choose a hero to destroy", discard: false });
    expect(d.options.map((o) => o.id)).toEqual(["hero_bard#0", "hero_fighter#0"]);

    const r = answer(e, s, "hero_fighter#0");
    expect(r.events).toEqual([
      { type: "HERO_DESTROYED", player: "p1", owner: "p3", hero: { id: "hero_fighter#0", def: "hero_fighter" }, item: { id: "item_plain#0", def: "item_plain" } },
    ]);
    expect(party(r.state, "p3")).toEqual([]);
    expect(r.state.discardPile.slice(-2)).toEqual(["hero_fighter#0", "item_plain#0"]);
    expect(e.getPlayerView(r.state, "p2").discardPile.slice(-2).map((c) => c.id)).toEqual(["hero_fighter#0", "item_plain#0"]);
  });

  it("does nothing when no hero fits; Party Leaders are never a target", () => {
    const e = engineWith({ smash: destroy({ owner: "any" }) });
    const before = start(e);
    // p1's only hero is the one rolling, and owner "any" includes it.
    const r = rollHero(e, before, "smash");
    expect(r.events.at(-1)).toMatchObject({ type: "HERO_DESTROYED", hero: { id: "hero_smash#0" } });
    expect(r.state.players.every((p) => p.leader !== null && !r.state.discardPile.includes(p.leader))).toBe(true);

    const others = engineWith({ smash: destroy() });
    const none = rollHero(others, start(others), "smash");
    expect(none.events.map((ev) => ev.type)).toEqual(["DICE_ROLLED", "ROLL_RESOLVED"]);
    expect(none.state.pendingDecision).toBeNull();
  });

  it("with chosenBy owner, the controller picks whose hero, then its owner picks which", () => {
    const e = engineWith({ smash: destroy({ chosenBy: "owner" }) });
    const state = inParty(inParty(start(e), "p2", "hero_bard#0", "hero_ranger#0"), "p3", "hero_fighter#0");
    let s = rollHero(e, state, "smash").state;
    expect(decision(s)).toMatchObject({ player: "p1", kind: "choosePlayer", prompt: "smash: choose whose hero", options: [{ id: "p2" }, { id: "p3" }] });
    s = answer(e, s, "p2").state;
    expect(decision(s)).toMatchObject({ player: "p2", kind: "chooseHero", discard: true });
    expect(decision(s).options.map((o) => o.id)).toEqual(["hero_bard#0", "hero_ranger#0"]);
    const r = answer(e, s, "hero_ranger#0");
    expect(r.events).toEqual([{ type: "HERO_DESTROYED", player: "p1", owner: "p2", hero: { id: "hero_ranger#0", def: "hero_ranger" }, item: null }]);
  });
});

describe("sacrifice", () => {
  const sacrifice = (amount: number): Effect => ({ op: "sacrifice", who: "self", amount });

  it("the player gives up their own heroes, one discard Decision each", () => {
    const e = engineWith({ offer: sacrifice(2) });
    const state = equip(inParty(start(e), "p1", "hero_bard#0", "hero_fighter#0"), "hero_bard#0", "item_plain#0");
    let s = rollHero(e, state, "offer").state;
    let d = decision(s);
    expect(d).toMatchObject({ player: "p1", kind: "chooseHero", prompt: "Choose a hero to sacrifice (1 of 2)", discard: true });
    expect(d.options.map((o) => o.id)).toEqual(["hero_bard#0", "hero_fighter#0", "hero_offer#0"]);
    expect(e.isDiscardDecision(s, "p1")).toBe(true);

    const first = answer(e, s, "hero_bard#0");
    expect(first.events).toEqual([
      { type: "HERO_SACRIFICED", player: "p1", hero: { id: "hero_bard#0", def: "hero_bard" }, item: { id: "item_plain#0", def: "item_plain" } },
    ]);
    s = first.state;
    d = decision(s);
    expect(d.prompt).toBe("Choose a hero to sacrifice (2 of 2)");
    expect(d.options.map((o) => o.id)).toEqual(["hero_fighter#0", "hero_offer#0"]);
    const r = answer(e, s, "hero_offer#0");
    expect(party(r.state, "p1").map((h) => h.instanceId)).toEqual(["hero_fighter#0"]);
    expect(r.state.discardPile.slice(-3)).toEqual(["hero_bard#0", "item_plain#0", "hero_offer#0"]);
    expect(r.state.phase).toEqual({ kind: "action" });
  });

  it("sacrifices the whole party when it is smaller than the amount, and does nothing with no heroes", () => {
    const e = engineWith({ offer: sacrifice(3) });
    const r = rollHero(e, start(e), "offer");
    // The rolling hero is the only one: one option, so it goes without asking.
    expect(r.events.map((ev) => ev.type)).toEqual(["DICE_ROLLED", "ROLL_RESOLVED", "HERO_SACRIFICED"]);
    expect(party(r.state, "p1")).toEqual([]);

    const each = engineWith({ offer: { op: "forEach", players: "other", effect: sacrifice(1) } });
    const none = rollHero(each, start(each), "offer");
    expect(none.events.map((ev) => ev.type)).toEqual(["DICE_ROLLED", "ROLL_RESOLVED"]);
    expect(none.state.pendingDecision).toBeNull();
  });
});

describe("pull", () => {
  const pull = (amount: number): Effect => ({ op: "pull", from: { choose: "otherWithCards" }, amount });

  it("takes random cards from the chosen player's hand with no Decision for which", () => {
    const e = engineWith({ grab: pull(2) });
    let s = rollHero(e, start(e), "grab").state;
    expect(decision(s)).toMatchObject({ player: "p1", kind: "choosePlayer", options: [{ id: "p2" }, { id: "p3" }] });
    const theirs = [...hand(s, "p3")];
    const mine = [...hand(s, "p1")];
    const r = answer(e, s, "p3");
    s = r.state;
    expect(s.pendingDecision).toBeNull();
    const pulled = r.events.map((ev) => (ev.type === "CARD_PULLED" ? ev.card!.id : ""));
    expect(r.events.map((ev) => ev.type)).toEqual(["CARD_PULLED", "CARD_PULLED"]);
    expect(r.events[0]).toMatchObject({ player: "p1", from: "p3" });
    expect(new Set(pulled).size).toBe(2);
    for (const card of pulled) expect(theirs).toContain(card);
    expect(hand(s, "p1")).toEqual([...mine, ...pulled]);
    expect(hand(s, "p3")).toEqual(theirs.filter((c) => !pulled.includes(c)));
  });

  it("is the same pull every time from the same seed", () => {
    const e = engineWith({ grab: pull(1) });
    const once = () => answer(e, rollHero(e, start(e), "grab").state, "p2").events;
    expect(once()).toEqual(once());
  });

  it("shows the pulled card only to the two players involved", () => {
    const e = engineWith({ grab: pull(1) });
    const r = answer(e, rollHero(e, start(e), "grab").state, "p2");
    const card = (r.events[0] as { card?: unknown }).card;
    expect(card).toBeDefined();
    expect(e.getPlayerEvents(r.events, "p1")).toEqual([{ type: "CARD_PULLED", player: "p1", from: "p2", card }]);
    expect(e.getPlayerEvents(r.events, "p2")).toEqual([{ type: "CARD_PULLED", player: "p1", from: "p2", card }]);
    expect(e.getPlayerEvents(r.events, "p3")).toEqual([{ type: "CARD_PULLED", player: "p1", from: "p2" }]);
    expect(e.getPlayerEvents(r.events, "spectator")).toEqual([{ type: "CARD_PULLED", player: "p1", from: "p2" }]);
    expect(JSON.stringify(e.getPlayerView(r.state, "p3"))).not.toContain((card as { id: string }).id);
  });

  it("takes the whole hand when it is smaller than the amount, and does nothing when nobody has cards", () => {
    const e = engineWith({ grab: pull(3) });
    const state = start(e, {}, 2);
    state.discardPile.push(...hand(state, "p2").slice(1));
    state.players[1]!.hand = hand(state, "p2").slice(0, 1);
    const r = rollHero(e, state, "grab");
    // Only p2 has cards to pull, so p1 isn't asked whom.
    expect(r.events.map((ev) => ev.type)).toEqual(["DICE_ROLLED", "ROLL_RESOLVED", "CARD_PULLED"]);
    expect(hand(r.state, "p2")).toEqual([]);

    const empty = start(e, {}, 2);
    empty.discardPile.push(...hand(empty, "p2"));
    empty.players[1]!.hand = [];
    const none = rollHero(e, empty, "grab");
    expect(none.events.map((ev) => ev.type)).toEqual(["DICE_ROLLED", "ROLL_RESOLVED"]);
    expect(none.state.pendingDecision).toBeNull();
  });

  it("never pulls from the puller's own hand", () => {
    const e = engineWith({ grab: { op: "pull", from: "self", amount: 1 } });
    const r = rollHero(e, start(e), "grab");
    expect(r.events.map((ev) => ev.type)).toEqual(["DICE_ROLLED", "ROLL_RESOLVED"]);
  });
});

describe("edge cases (TECHNICAL_DESIGN.md §7.6)", () => {
  it("an effect finishes when its hero is stolen partway through, and its controller stays the same", () => {
    // p1's hero: p2 steals one of p1's heroes, then "you" draw 1 and pull 1 from p2.
    const e = engineWith({
      bait: {
        op: "sequence",
        steps: [
          { op: "forEach", players: "other", effect: { op: "optional", chooser: "self", effect: steal({ owner: "any" }, "activePlayer") } },
          { op: "draw", who: "self", amount: 1 },
          { op: "pull", from: { choose: "otherWithHeroes" }, amount: 1 },
        ],
      },
    });
    const state = start(e);
    const top = state.mainDeck[0]!;
    let s = rollHero(e, state, "bait").state;
    expect(decision(s)).toMatchObject({ player: "p2", kind: "confirmOptional" });
    // p2 steals the hero whose effect this is: p1's only hero, so nobody is asked which.
    const stolen = answer(e, s, "accept");
    expect(stolen.events).toEqual([{ type: "HERO_STOLEN", player: "p2", from: "p1", hero: { id: "hero_bait#0", def: "hero_bait" }, item: null }]);
    s = stolen.state;
    expect(party(s, "p2").map((h) => h.instanceId)).toEqual(["hero_bait#0"]);
    expect(decision(s)).toMatchObject({ player: "p3", kind: "confirmOptional" });

    // p3 has nothing left to steal; the effect carries on for p1.
    const r = answer(e, s, "accept");
    expect(r.events.map((ev) => ev.type)).toEqual(["CARD_DRAWN", "CARD_PULLED"]);
    expect(r.events[0]).toMatchObject({ player: "p1", card: { id: top } });
    expect(r.events[1]).toMatchObject({ player: "p1", from: "p2" });
    expect(hand(r.state, "p1")).toContain(top);
    expect(r.state.stack).toEqual([]);
    expect(r.state.phase).toEqual({ kind: "action" });
    expect(e.getActivePlayer(r.state)).toBe("p1");
  });

  it("a steal that wins the game during another player's turn ends the game", () => {
    // p1's hero lets every other player steal from them; p2 is one class away.
    const e = engineWith({ gift: { op: "forEach", players: "other", effect: steal({}, "activePlayer") } });
    let state = inParty(start(e), "p2", "hero_fighter#0", "hero_guardian#0", "hero_ranger#0", "hero_thief#0");
    state = leader(inParty(state, "p1", "hero_bard#0"), "p2", "wizard");
    expect(e.getActivePlayer(state)).toBe("p1");
    let s = rollHero(e, state, "gift").state;
    expect(decision(s)).toMatchObject({ player: "p2", kind: "chooseHero" });
    const r = answer(e, s, "hero_bard#0");
    expect(r.events).toEqual([
      { type: "HERO_STOLEN", player: "p2", from: "p1", hero: { id: "hero_bard#0", def: "hero_bard" }, item: null },
      { type: "GAME_WON", player: "p2", reason: "classes" },
    ]);
    // p3's steal never happens.
    expect(r.state).toMatchObject({ winner: "p2", winReason: "classes", phase: { kind: "gameOver" }, stack: [], pendingDecision: null });
    s = r.state;
    expect(party(s, "p3")).toEqual([]);
  });
});

describe("custom handler pullAgainIfType", () => {
  const pullAgain = (cardType: string): Effect => ({ op: "custom", handler: "pullAgainIfType", params: { cardType } });
  /** `player`'s hand is exactly `cards`; what they held goes to the discard pile. */
  const handOf = (state: GameState, player: string, ...cards: string[]) => {
    const p = state.players.find((q) => q.id === player)!;
    state.discardPile.push(...p.hand);
    p.hand = [];
    return give(state, player, ...cards);
  };
  const pulled = (events: GameEvent[]) => events.filter((ev) => ev.type === "CARD_PULLED");

  it("pulls a second card from the same player when the first is of the named type", () => {
    const e = engineWith({ claw: pullAgain("hero") });
    const state = handOf(start(e), "p2", "hero_bard#0", "hero_fighter#0", "hero_ranger#0");
    let s = rollHero(e, state, "claw").state;
    expect(decision(s)).toMatchObject({ player: "p1", kind: "choosePlayer", options: [{ id: "p2" }, { id: "p3" }] });
    const r = answer(e, s, "p2");
    s = r.state;
    expect(s.pendingDecision).toBeNull();
    expect(pulled(r.events)).toHaveLength(2);
    for (const ev of pulled(r.events)) expect(ev).toMatchObject({ player: "p1", from: "p2" });
    // Never more than two, though the second is a hero too.
    expect(hand(s, "p2")).toHaveLength(1);
    expect(s.phase).toEqual({ kind: "action" });
  });

  it("pulls only one card when it isn't of the named type", () => {
    const e = engineWith({ claw: pullAgain("hero") });
    const state = handOf(start(e), "p2", "challenge#0", "challenge#1");
    const r = answer(e, rollHero(e, state, "claw").state, "p2");
    expect(pulled(r.events)).toHaveLength(1);
    expect(hand(r.state, "p2")).toHaveLength(1);
  });

  it("checks the type the card names in its params", () => {
    const e = engineWith({ knuckle: pullAgain("challenge") });
    const state = handOf(start(e), "p2", "challenge#0", "challenge#1");
    const r = answer(e, rollHero(e, state, "knuckle").state, "p2");
    expect(pulled(r.events)).toHaveLength(2);
    expect(hand(r.state, "p2")).toEqual([]);
  });

  it("fails as the cards load when params.cardType isn't a card type, wherever the op sits", () => {
    const load = (effect: Effect) => () => createRoomEngine(defsWith({ claw: effect }));
    expect(load(pullAgain("heroes"))).toThrow(CardLoadError);
    expect(load(pullAgain("heroes"))).toThrow(/card "hero_claw": field "effect.params.cardType": must be one of "leader", .*"hero"/);
    expect(load({ op: "custom", handler: "pullAgainIfType" })).toThrow(/card "hero_claw": field "effect.params.cardType"/);
    expect(load({ op: "sequence", steps: [{ op: "draw", who: "self", amount: 1 }, pullAgain("Hero")] })).toThrow(
      /card "hero_claw": field "effect.steps.1.params.cardType"/,
    );
    expect(load(pullAgain("challenge"))).not.toThrow();
  });

  it("stops when the hand is empty after the first pull, and does nothing when nobody has cards", () => {
    const e = engineWith({ claw: pullAgain("hero") });
    const state = handOf(handOf(start(e), "p2", "hero_bard#0"), "p3");
    // Only p2 has cards, so p1 isn't asked whom.
    const r = rollHero(e, state, "claw");
    expect(r.events.map((ev) => ev.type)).toEqual(["DICE_ROLLED", "ROLL_RESOLVED", "CARD_PULLED"]);
    expect(hand(r.state, "p1")).toContain("hero_bard#0");

    const empty = handOf(handOf(start(e), "p2"), "p3");
    const none = rollHero(e, empty, "claw");
    expect(none.events.map((ev) => ev.type)).toEqual(["DICE_ROLLED", "ROLL_RESOLVED"]);
    expect(none.state.pendingDecision).toBeNull();
  });
});

describe("custom handler stealThenPullSamePlayer", () => {
  const rob: Effect = { op: "custom", handler: "stealThenPullSamePlayer" };
  /** `player`'s hand is exactly `cards`; what they held goes to the discard pile. */
  const handOf = (state: GameState, player: string, ...cards: string[]) => {
    const p = state.players.find((q) => q.id === player)!;
    state.discardPile.push(...p.hand);
    p.hand = [];
    return give(state, player, ...cards);
  };

  it("the controller picks a player, steals a hero of their choice from them, then pulls a card from that same player", () => {
    const e = engineWith({ rob });
    const state = handOf(handOf(inParty(inParty(start(e), "p2", "hero_bard#0", "hero_fighter#0"), "p3", "hero_ranger#0"), "p2", "challenge#0"), "p3", "challenge#1");
    let s = rollHero(e, state, "rob").state;
    expect(decision(s)).toMatchObject({ player: "p1", kind: "choosePlayer", options: [{ id: "p2" }, { id: "p3" }] });
    s = answer(e, s, "p2").state;
    expect(decision(s)).toMatchObject({ player: "p1", kind: "chooseHero", discard: false });
    expect(decision(s).options.map((o) => o.id)).toEqual(["hero_bard#0", "hero_fighter#0"]);
    const r = answer(e, s, "hero_fighter#0");
    expect(r.events.map((ev) => ev.type)).toEqual(["HERO_STOLEN", "CARD_PULLED"]);
    expect(r.events[1]).toMatchObject({ player: "p1", from: "p2", card: { id: "challenge#0" } });
    expect(party(r.state, "p1").map((h) => h.instanceId)).toEqual(["hero_rob#0", "hero_fighter#0"]);
    expect(hand(r.state, "p1")).toContain("challenge#0");
    expect(hand(r.state, "p3")).toEqual(["challenge#1"]);
    expect(r.state.pendingDecision).toBeNull();
    expect(r.state.phase).toEqual({ kind: "action" });
  });

  it("does what it can: only steals from a player with no cards, only pulls from a player with no heroes", () => {
    const e = engineWith({ rob });
    // p2 has a hero and no cards; p3 has cards and no hero.
    const state = handOf(handOf(inParty(start(e), "p2", "hero_bard#0"), "p2"), "p3", "challenge#1");
    let s = rollHero(e, state, "rob").state;
    expect(decision(s).options).toEqual([{ id: "p2" }, { id: "p3" }]);
    const stole = answer(e, s, "p2");
    expect(stole.events.map((ev) => ev.type)).toEqual(["HERO_STOLEN"]);

    s = rollHero(e, state, "rob").state;
    const pulled = answer(e, s, "p3");
    expect(pulled.events.map((ev) => ev.type)).toEqual(["CARD_PULLED"]);
    expect(pulled.events[0]).toMatchObject({ player: "p1", from: "p3" });
    expect(party(pulled.state, "p2").map((h) => h.instanceId)).toEqual(["hero_bard#0"]);
  });

  it("does nothing when no other player has a hero or a card", () => {
    const e = engineWith({ rob });
    const state = handOf(handOf(start(e), "p2"), "p3");
    const r = rollHero(e, state, "rob");
    expect(r.events.map((ev) => ev.type)).toEqual(["DICE_ROLLED", "ROLL_RESOLVED"]);
    expect(r.state.pendingDecision).toBeNull();
  });
});

describe("custom handler stealThenRollIt", () => {
  const nab: Effect = { op: "custom", handler: "stealThenRollIt" };
  const drawTwo: Effect = { op: "draw", who: "self", amount: 2 };

  it("the controller steals a hero of their choice, then rolls for it at once, spending no action point", () => {
    const e = engineWith({ nab, drawer: drawTwo });
    const state = inParty(inParty(start(e), "p2", "hero_drawer#0", "hero_bard#0"), "p3", "hero_ranger#0");
    let s = rollHero(e, state, "nab").state;
    const ap = s.actionPoints;
    expect(decision(s)).toMatchObject({ player: "p1", kind: "choosePlayer", options: [{ id: "p2" }, { id: "p3" }] });
    s = answer(e, s, "p2").state;
    expect(decision(s)).toMatchObject({ player: "p1", kind: "chooseHero", discard: false });
    expect(decision(s).options.map((o) => o.id)).toEqual(["hero_bard#0", "hero_drawer#0"]);
    const handBefore = hand(s, "p1").length;
    const r = passAll(e, answer(e, dice(s, 4, 3), "hero_drawer#0").state);
    expect(party(r.state, "p1").map((h) => h.instanceId)).toEqual(["hero_nab#0", "hero_drawer#0"]);
    expect(party(r.state, "p1")[1]!.rolledThisTurn).toBe(true);
    expect(r.events.map((ev) => ev.type)).toEqual(["ROLL_RESOLVED", "CARD_DRAWN", "CARD_DRAWN"]);
    expect(r.events[0]).toMatchObject({ rollKind: "heroEffect", hero: { id: "hero_drawer#0" }, succeeded: true });
    expect(hand(r.state, "p1").length).toBe(handBefore + 2);
    expect(r.state.actionPoints).toBe(ap);
    expect(r.state.phase).toEqual({ kind: "action" });
  });

  it("a failed roll uses the stolen hero's roll and does nothing more", () => {
    const e = engineWith({ nab, drawer: drawTwo });
    const state = inParty(start(e), "p2", "hero_drawer#0");
    const handBefore = hand(state, "p1").length;
    // Only one hero to steal: no Decision. Its roll of 2 fails.
    const s = roll(e, dice(inParty(state, "p1", "hero_nab#0"), 4, 3, 1, 1), { type: "ROLL_HERO_EFFECT", player: "p1", hero: "hero_nab#0" }).state;
    expect(s.pendingDecision).toBeNull();
    expect(party(s, "p1").map((h) => h.instanceId)).toEqual(["hero_nab#0", "hero_drawer#0"]);
    expect(hand(s, "p1").length).toBe(handBefore);
    expect(party(s, "p1")[1]!.rolledThisTurn).toBe(true);
  });

  it("can't roll a stolen hero that already rolled this turn, unless rollFlagFollowsHero is off", () => {
    const e = engineWith({ nab, drawer: drawTwo });
    const rolled = inParty(start(e), "p2", "hero_drawer#0");
    party(rolled, "p2")[0]!.rolledThisTurn = true;
    const r = rollHero(e, rolled, "nab");
    expect(r.events.map((ev) => ev.type)).toEqual(["DICE_ROLLED", "ROLL_RESOLVED", "HERO_STOLEN"]);
    expect(party(r.state, "p1").map((h) => h.instanceId)).toEqual(["hero_nab#0", "hero_drawer#0"]);

    const reset = inParty(start(e, { rollFlagFollowsHero: false }), "p2", "hero_drawer#0");
    party(reset, "p2")[0]!.rolledThisTurn = true;
    const again = roll(e, dice(inParty(reset, "p1", "hero_nab#0"), 4, 3, 1, 1), { type: "ROLL_HERO_EFFECT", player: "p1", hero: "hero_nab#0" });
    expect(again.events.map((ev) => ev.type)).toEqual(["DICE_ROLLED", "ROLL_RESOLVED", "HERO_STOLEN", "DICE_ROLLED", "ROLL_RESOLVED"]);
    expect(again.events[3]).toMatchObject({ rollKind: "heroEffect", hero: { id: "hero_drawer#0" } });
  });

  it("does nothing when no other player has a hero", () => {
    const e = engineWith({ nab });
    const r = rollHero(e, start(e), "nab");
    expect(r.events.map((ev) => ev.type)).toEqual(["DICE_ROLLED", "ROLL_RESOLVED"]);
    expect(r.state.pendingDecision).toBeNull();
  });
});

describe("custom handler stealAndSwapSelf", () => {
  const swap: Effect = { op: "custom", handler: "stealAndSwapSelf" };
  const ids = (s: GameState, player: string) => party(s, player).map((h) => h.instanceId);

  it("the controller steals a hero of their choice from a player they choose, then this hero moves to that player's party", () => {
    const e = engineWith({ swap });
    const state = inParty(inParty(start(e), "p2", "hero_fighter#0", "hero_bard#0"), "p3", "hero_ranger#0");
    let s = rollHero(e, state, "swap").state;
    expect(decision(s)).toMatchObject({ player: "p1", kind: "choosePlayer", options: [{ id: "p2" }, { id: "p3" }] });
    s = answer(e, s, "p2").state;
    expect(decision(s)).toMatchObject({ player: "p1", kind: "chooseHero", discard: false });
    expect(decision(s).options.map((o) => o.id)).toEqual(["hero_bard#0", "hero_fighter#0"]);
    const r = answer(e, s, "hero_bard#0");
    expect(r.events).toEqual([
      { type: "HERO_STOLEN", player: "p1", from: "p2", hero: { id: "hero_bard#0", def: "hero_bard" }, item: null },
      { type: "HERO_MOVED", player: "p1", to: "p2", hero: { id: "hero_swap#0", def: "hero_swap" }, item: null },
    ]);
    expect(ids(r.state, "p1")).toEqual(["hero_bard#0"]);
    expect(ids(r.state, "p2")).toEqual(["hero_fighter#0", "hero_swap#0"]);
    // It keeps its roll flag (rollFlagFollowsHero), so its new owner can't roll it again this turn.
    expect(party(r.state, "p2")[1]!.rolledThisTurn).toBe(true);
    expect(r.state.pendingDecision).toBeNull();
    expect(r.state.phase).toEqual({ kind: "action" });
  });

  it("this hero takes its item with it", () => {
    const e = engineWith({ swap });
    const state = equip(inParty(inParty(start(e), "p1", "hero_swap#0"), "p2", "hero_fighter#0"), "hero_swap#0", "item_plain#0");
    const r = roll(e, dice(state, 4, 3), { type: "ROLL_HERO_EFFECT", player: "p1", hero: "hero_swap#0" });
    expect(r.events.at(-1)).toMatchObject({ type: "HERO_MOVED", player: "p1", to: "p2", item: { id: "item_plain#0" } });
    expect(party(r.state, "p2").find((h) => h.instanceId === "hero_swap#0")!.equippedItem).toBe("item_plain#0");
  });

  it("skips a protected party, and does nothing when no other player has a hero to steal", () => {
    const e = engineWith({ swap });
    const state = inParty(inParty(start(e), "p2", "hero_fighter#0"), "p3", "hero_ranger#0");
    state.players.find((p) => p.id === "p2")!.protectedFrom.push("steal");
    // Only p3 can be stolen from: no Decision.
    const r = rollHero(e, state, "swap");
    expect(r.events.map((ev) => ev.type)).toEqual(["DICE_ROLLED", "ROLL_RESOLVED", "HERO_STOLEN", "HERO_MOVED"]);
    expect(ids(r.state, "p3")).toEqual(["hero_swap#0"]);

    const none = rollHero(e, start(e), "swap");
    expect(none.events.map((ev) => ev.type)).toEqual(["DICE_ROLLED", "ROLL_RESOLVED"]);
    expect(ids(none.state, "p1")).toEqual(["hero_swap#0"]);
  });
});

describe("custom handler pullThenVictimMayDraw", () => {
  const raid = (params: Record<string, unknown> = { count: 2 }): Effect => ({ op: "custom", handler: "pullThenVictimMayDraw", params });
  /** `player`'s hand is exactly `cards`; what they held goes to the discard pile. */
  const handOf = (state: GameState, player: string, ...cards: string[]) => {
    const p = state.players.find((q) => q.id === player)!;
    state.discardPile.push(...p.hand);
    p.hand = [];
    return give(state, player, ...cards);
  };

  it("pulls params.count cards from the chosen player, who may then draw a card", () => {
    const e = engineWith({ raid: raid() });
    const state = handOf(start(e), "p2", "challenge#0", "challenge#1", "hero_bard#0");
    let s = rollHero(e, state, "raid").state;
    expect(decision(s)).toMatchObject({ player: "p1", kind: "choosePlayer", options: [{ id: "p2" }, { id: "p3" }] });
    const r = answer(e, s, "p2");
    s = r.state;
    expect(r.events.map((ev) => ev.type)).toEqual(["CARD_PULLED", "CARD_PULLED"]);
    for (const ev of r.events) expect(ev).toMatchObject({ player: "p1", from: "p2" });
    expect(hand(s, "p2")).toHaveLength(1);
    expect(decision(s)).toMatchObject({ player: "p2", kind: "confirmOptional", discard: false });
    expect(decision(s).options.map((o) => o.id)).toEqual(["decline", "accept"]);

    const drew = answer(e, s, "accept");
    expect(drew.events.map((ev) => ev.type)).toEqual(["CARD_DRAWN"]);
    expect(drew.events[0]).toMatchObject({ player: "p2" });
    expect(hand(drew.state, "p2")).toHaveLength(2);
    expect(drew.state.pendingDecision).toBeNull();
    expect(drew.state.phase).toEqual({ kind: "action" });

    const declined = answer(e, s, "decline");
    expect(declined.events).toEqual([]);
    expect(hand(declined.state, "p2")).toHaveLength(1);
    expect(declined.state.phase).toEqual({ kind: "action" });
  });

  it("pulls what there is from a short hand, and still offers the draw", () => {
    const e = engineWith({ raid: raid({ count: 3 }) });
    const state = handOf(start(e), "p2", "challenge#0");
    const r = answer(e, rollHero(e, state, "raid").state, "p2");
    expect(r.events.map((ev) => ev.type)).toEqual(["CARD_PULLED"]);
    expect(hand(r.state, "p2")).toEqual([]);
    expect(decision(r.state)).toMatchObject({ player: "p2", kind: "confirmOptional" });
  });

  it("does nothing when no other player has cards", () => {
    const e = engineWith({ raid: raid() });
    const state = handOf(handOf(start(e), "p2"), "p3");
    const r = rollHero(e, state, "raid");
    expect(r.events.map((ev) => ev.type)).toEqual(["DICE_ROLLED", "ROLL_RESOLVED"]);
    expect(r.state.pendingDecision).toBeNull();
  });

  it("fails as the cards load when params.count isn't a whole number above 0", () => {
    const load = (effect: Effect) => () => createRoomEngine(defsWith({ raid: effect }));
    expect(load(raid())).not.toThrow();
    expect(load(raid({ count: 0 }))).toThrow(/card "hero_raid": field "effect.params.count": must be a whole number above 0/);
    expect(load({ op: "custom", handler: "pullThenVictimMayDraw" })).toThrow(CardLoadError);
  });
});

describe("custom handler eachOtherDiscardsTakeOne", () => {
  const gather: Effect = { op: "custom", handler: "eachOtherDiscardsTakeOne" };
  /** `player`'s hand is exactly `cards`; what they held goes to the discard pile. */
  const handOf = (state: GameState, player: string, ...cards: string[]) => {
    const p = state.players.find((q) => q.id === player)!;
    state.discardPile.push(...p.hand);
    p.hand = [];
    return give(state, player, ...cards);
  };

  it("has each other player discard a card of their choice, then the controller takes one of them", () => {
    const e = engineWith({ gather });
    const state = handOf(handOf(start(e), "p2", "hero_bard#0", "challenge#0"), "p3", "hero_fighter#0", "challenge#1");
    let s = rollHero(e, state, "gather").state;
    // In turn order after the controller, each discarder picks their own card.
    expect(decision(s)).toMatchObject({ player: "p2", kind: "chooseCardFromHand", discard: true });
    s = answer(e, s, "hero_bard#0").state;
    expect(decision(s)).toMatchObject({ player: "p3", kind: "chooseCardFromHand", discard: true });
    s = answer(e, s, "challenge#1").state;
    expect(hand(s, "p2")).toEqual(["challenge#0"]);
    expect(hand(s, "p3")).toEqual(["hero_fighter#0"]);
    // The controller picks only among the cards just discarded.
    expect(decision(s)).toMatchObject({ player: "p1", kind: "chooseCard", discard: false });
    expect(decision(s).options.map((o) => o.id)).toEqual(["challenge#1", "hero_bard#0"]);
    const r = answer(e, s, "hero_bard#0");
    s = r.state;
    expect(hand(s, "p1")).toContain("hero_bard#0");
    expect(s.discardPile).toContain("challenge#1");
    expect(s.discardPile).not.toContain("hero_bard#0");
    expect(r.events).toContainEqual(expect.objectContaining({ type: "CARD_SEARCHED", player: "p1", from: "discardPile" }));
    expect(s.pendingDecision).toBeNull();
    expect(s.phase).toEqual({ kind: "action" });
  });

  it("skips a player with no cards, and the controller takes a lone discard without a Decision", () => {
    const e = engineWith({ gather });
    const state = handOf(handOf(start(e), "p2"), "p3", "hero_fighter#0", "challenge#1");
    let s = rollHero(e, state, "gather").state;
    expect(decision(s)).toMatchObject({ player: "p3" });
    s = answer(e, s, "challenge#1").state;
    expect(s.pendingDecision).toBeNull();
    expect(hand(s, "p1")).toContain("challenge#1");
    expect(s.discardPile).not.toContain("challenge#1");
  });

  it("does nothing when no other player has cards", () => {
    const e = engineWith({ gather });
    const state = handOf(handOf(start(e), "p2"), "p3");
    const r = rollHero(e, state, "gather");
    expect(r.events.map((ev) => ev.type)).toEqual(["DICE_ROLLED", "ROLL_RESOLVED"]);
    expect(r.state.pendingDecision).toBeNull();
  });
});

describe("custom handler eachOtherGivesCard", () => {
  const tithe: Effect = { op: "custom", handler: "eachOtherGivesCard" };
  /** `player`'s hand is exactly `cards`; what they held goes to the discard pile. */
  const handOf = (state: GameState, player: string, ...cards: string[]) => {
    const p = state.players.find((q) => q.id === player)!;
    state.discardPile.push(...p.hand);
    p.hand = [];
    return give(state, player, ...cards);
  };

  it("has each other player give the controller a card of their choice", () => {
    const e = engineWith({ tithe });
    const state = handOf(handOf(start(e), "p2", "hero_bard#0", "challenge#0"), "p3", "hero_fighter#0", "challenge#1");
    let s = rollHero(e, state, "tithe").state;
    // In turn order after the controller, each giver picks from their own hand.
    expect(decision(s)).toMatchObject({ player: "p2", kind: "chooseCardFromHand", discard: false });
    expect(decision(s).options.map((o) => o.id).sort()).toEqual(["challenge#0", "hero_bard#0"]);
    let r = answer(e, s, "hero_bard#0");
    s = r.state;
    expect(r.events).toContainEqual(expect.objectContaining({ type: "CARD_PULLED", player: "p1", from: "p2" }));
    expect(decision(s)).toMatchObject({ player: "p3", kind: "chooseCardFromHand", discard: false });
    r = answer(e, s, "challenge#1");
    s = r.state;
    expect(hand(s, "p1")).toEqual(expect.arrayContaining(["hero_bard#0", "challenge#1"]));
    expect(hand(s, "p2")).toEqual(["challenge#0"]);
    expect(hand(s, "p3")).toEqual(["hero_fighter#0"]);
    expect(s.discardPile).not.toContain("hero_bard#0");
    expect(s.pendingDecision).toBeNull();
    expect(s.phase).toEqual({ kind: "action" });
  });

  it("skips a player with no cards", () => {
    const e = engineWith({ tithe });
    const state = handOf(handOf(start(e), "p2"), "p3", "hero_fighter#0", "challenge#1");
    let s = rollHero(e, state, "tithe").state;
    expect(decision(s)).toMatchObject({ player: "p3" });
    s = answer(e, s, "challenge#1").state;
    expect(s.pendingDecision).toBeNull();
    expect(hand(s, "p1")).toContain("challenge#1");
    expect(hand(s, "p3")).toEqual(["hero_fighter#0"]);
  });

  it("does nothing when no other player has cards", () => {
    const e = engineWith({ tithe });
    const state = handOf(handOf(start(e), "p2"), "p3");
    const r = rollHero(e, state, "tithe");
    expect(r.events.map((ev) => ev.type)).toEqual(["DICE_ROLLED", "ROLL_RESOLVED"]);
    expect(r.state.pendingDecision).toBeNull();
  });
});

describe("custom handler drawRevealThen", () => {
  const drawReveal = (params: Record<string, unknown> = { count: 2, cardType: "challenge", then: "destroy" }): Effect => ({
    op: "custom",
    handler: "drawRevealThen",
    params,
  });
  /** The main deck starts with `cards`, taken from wherever they are. */
  const deckTop = (state: GameState, ...cards: string[]) => {
    for (const p of state.players) p.hand = p.hand.filter((c) => !cards.includes(c));
    state.discardPile = state.discardPile.filter((c) => !cards.includes(c));
    state.mainDeck = [...cards, ...state.mainDeck.filter((c) => !cards.includes(c))];
    return state;
  };
  const drawn = (events: GameEvent[]) => events.filter((ev) => ev.type === "CARD_DRAWN");

  it("draws, then the controller may reveal a drawn card of the named type to destroy a hero", () => {
    const e = engineWith({ sift: drawReveal() });
    const state = inParty(deckTop(start(e), "hero_bard#0", "challenge#0"), "p2", "hero_fighter#0", "hero_ranger#0");
    const r0 = rollHero(e, state, "sift");
    let s = r0.state;
    expect(drawn(r0.events)).toHaveLength(2);
    expect(hand(s, "p1")).toEqual(expect.arrayContaining(["hero_bard#0", "challenge#0"]));
    expect(decision(s)).toMatchObject({ player: "p1", kind: "confirmOptional" });

    const r = answer(e, s, "accept");
    s = r.state;
    // The only drawn card of the type is revealed without a pick, then the controller picks a hero to destroy.
    expect(r.events).toContainEqual({ type: "CARD_REVEALED", player: "p1", card: { id: "challenge#0", def: "challenge" } });
    expect(decision(s)).toMatchObject({ player: "p1", kind: "chooseHero" });
    expect(decision(s).options.map((o) => o.id)).toEqual(["hero_fighter#0", "hero_ranger#0"]);
    s = answer(e, s, "hero_fighter#0").state;
    expect(party(s, "p2").map((h) => h.instanceId)).toEqual(["hero_ranger#0"]);
    expect(s.discardPile).toContain("hero_fighter#0");
    // Revealing keeps the card in hand.
    expect(hand(s, "p1")).toContain("challenge#0");
    expect(s.phase).toEqual({ kind: "action" });
  });

  it("the revealed card is public in every player's events", () => {
    const e = engineWith({ sift: drawReveal() });
    const state = inParty(deckTop(start(e), "challenge#0", "hero_bard#0"), "p2", "hero_fighter#0");
    const r = answer(e, rollHero(e, state, "sift").state, "accept");
    const revealed = { type: "CARD_REVEALED", player: "p1", card: { id: "challenge#0", def: "challenge" } };
    expect(e.getPlayerEvents(r.events, "p3")).toContainEqual(revealed);
    expect(e.getPlayerEvents(r.events, "spectator")).toContainEqual(revealed);
  });

  it("with several drawn cards of the type, the controller picks which to reveal", () => {
    const e = engineWith({ sift: drawReveal() });
    const state = inParty(deckTop(start(e), "challenge#0", "challenge#1"), "p2", "hero_fighter#0", "hero_ranger#0");
    let s = answer(e, rollHero(e, state, "sift").state, "accept").state;
    expect(decision(s)).toMatchObject({ player: "p1", kind: "chooseCardFromHand", discard: false });
    expect(decision(s).options.map((o) => o.id).sort()).toEqual(["challenge#0", "challenge#1"]);
    const r = answer(e, s, "challenge#1");
    expect(r.events).toContainEqual({ type: "CARD_REVEALED", player: "p1", card: { id: "challenge#1", def: "challenge" } });
    s = r.state;
    expect(decision(s)).toMatchObject({ player: "p1", kind: "chooseHero" });
  });

  it("declining reveals nothing and destroys nothing", () => {
    const e = engineWith({ sift: drawReveal() });
    const state = inParty(deckTop(start(e), "challenge#0", "hero_bard#0"), "p2", "hero_fighter#0");
    const r = answer(e, rollHero(e, state, "sift").state, "decline");
    expect(r.events.map((ev) => ev.type)).not.toContain("CARD_REVEALED");
    expect(r.state.pendingDecision).toBeNull();
    expect(party(r.state, "p2")).toHaveLength(1);
  });

  it("asks nothing when no drawn card is of the type, even if one already in hand is", () => {
    const e = engineWith({ sift: drawReveal() });
    const state = inParty(give(deckTop(start(e), "hero_bard#0", "hero_ranger#0"), "p1", "challenge#0"), "p2", "hero_fighter#0");
    const r = rollHero(e, state, "sift");
    expect(drawn(r.events)).toHaveLength(2);
    expect(r.state.pendingDecision).toBeNull();
    expect(party(r.state, "p2")).toHaveLength(1);
  });

  it("draws the number of cards params.count names, and checks the type params.cardType names", () => {
    const e = engineWith({ sift: drawReveal({ count: 3, cardType: "hero", then: "destroy" }) });
    const state = inParty(deckTop(start(e), "challenge#0", "challenge#1", "hero_bard#0"), "p2", "hero_fighter#0");
    const r = rollHero(e, state, "sift");
    expect(drawn(r.events)).toHaveLength(3);
    expect(decision(r.state)).toMatchObject({ player: "p1", kind: "confirmOptional" });
  });

  it("fails as the cards load when its params can't run", () => {
    const load = (effect: Effect) => () => createRoomEngine(defsWith({ sift: effect }));
    expect(load(drawReveal())).not.toThrow();
    expect(load(drawReveal({ count: 0, cardType: "challenge", then: "destroy" }))).toThrow(/card "hero_sift": field "effect.params.count"/);
    expect(load(drawReveal({ count: 2, cardType: "challenges", then: "destroy" }))).toThrow(/card "hero_sift": field "effect.params.cardType"/);
    expect(load(drawReveal({ count: 2, cardType: "challenge", then: "steal" }))).toThrow(
      /card "hero_sift": field "effect.params.then": must be one of "destroy"/,
    );
    expect(load({ op: "custom", handler: "drawRevealThen" })).toThrow(CardLoadError);
  });
});

describe("custom handler discardUpToThenDestroyEach", () => {
  const discardDestroy = (params: Record<string, unknown> = { max: 2 }): Effect => ({ op: "custom", handler: "discardUpToThenDestroyEach", params });
  const emptyHand = (state: GameState, player: string) => {
    const p = state.players.find((q) => q.id === player)!;
    state.discardPile.push(...p.hand);
    p.hand = [];
    return state;
  };

  it("the controller discards cards one by one, then destroys a hero for each", () => {
    const e = engineWith({ purge: discardDestroy() });
    const state = inParty(give(start(e), "p1", "challenge#0", "challenge#1"), "p2", "hero_fighter#0", "hero_ranger#0");
    let s = rollHero(e, state, "purge").state;
    expect(decision(s)).toMatchObject({ player: "p1", kind: "confirmOptional" });
    s = answer(e, s, "accept").state;
    expect(decision(s)).toMatchObject({ player: "p1", kind: "chooseCardFromHand", discard: true });
    let r = answer(e, s, "challenge#0");
    expect(r.events).toContainEqual({ type: "CARD_DISCARDED", player: "p1", card: { id: "challenge#0", def: "challenge" } });
    expect(decision(r.state)).toMatchObject({ player: "p1", kind: "confirmOptional" });
    s = answer(e, r.state, "accept").state;
    s = answer(e, s, "challenge#1").state;
    // Two discarded, the most params.max allows: no third offer, straight to the first destroy.
    expect(hand(s, "p1")).not.toContain("challenge#1");
    expect(decision(s)).toMatchObject({ player: "p1", kind: "chooseHero" });
    // The second destroy has one hero left to take, so it needs no pick.
    r = answer(e, s, "hero_fighter#0");
    expect(r.events.filter((ev) => ev.type === "HERO_DESTROYED")).toHaveLength(2);
    expect(party(r.state, "p2")).toEqual([]);
    expect(r.state.discardPile).toEqual(expect.arrayContaining(["hero_fighter#0", "hero_ranger#0"]));
    expect(r.state.phase).toEqual({ kind: "action" });
  });

  it("stopping early destroys only as many heroes as cards were discarded", () => {
    const e = engineWith({ purge: discardDestroy({ max: 3 }) });
    const state = inParty(give(start(e), "p1", "challenge#0", "challenge#1"), "p2", "hero_fighter#0", "hero_ranger#0");
    let s = answer(e, rollHero(e, state, "purge").state, "accept").state;
    s = answer(e, s, "challenge#0").state;
    expect(decision(s)).toMatchObject({ player: "p1", kind: "confirmOptional" });
    s = answer(e, s, "decline").state;
    const r = answer(e, s, "hero_fighter#0");
    expect(r.state.pendingDecision).toBeNull();
    expect(party(r.state, "p2").map((h) => h.instanceId)).toEqual(["hero_ranger#0"]);
    expect(hand(r.state, "p1")).toContain("challenge#1");
  });

  it("declining at once discards and destroys nothing", () => {
    const e = engineWith({ purge: discardDestroy() });
    const state = inParty(give(start(e), "p1", "challenge#0"), "p2", "hero_fighter#0");
    const r = answer(e, rollHero(e, state, "purge").state, "decline");
    expect(r.events.map((ev) => ev.type)).not.toContain("CARD_DISCARDED");
    expect(r.state.pendingDecision).toBeNull();
    expect(party(r.state, "p2")).toHaveLength(1);
  });

  it("stops offering once the hand is empty", () => {
    const e = engineWith({ purge: discardDestroy({ max: 3 }) });
    const state = inParty(give(emptyHand(start(e), "p1"), "p1", "challenge#0"), "p2", "hero_fighter#0", "hero_ranger#0");
    let s = answer(e, rollHero(e, state, "purge").state, "accept").state;
    // The only card is discarded without a pick, and with the hand empty there is no further offer.
    expect(hand(s, "p1")).toEqual([]);
    expect(decision(s)).toMatchObject({ player: "p1", kind: "chooseHero" });
    s = answer(e, s, "hero_ranger#0").state;
    expect(s.pendingDecision).toBeNull();
    expect(party(s, "p2").map((h) => h.instanceId)).toEqual(["hero_fighter#0"]);
  });

  it("asks nothing with an empty hand", () => {
    const e = engineWith({ purge: discardDestroy() });
    const state = inParty(emptyHand(start(e), "p1"), "p2", "hero_fighter#0");
    const r = rollHero(e, state, "purge");
    expect(r.state.pendingDecision).toBeNull();
    expect(party(r.state, "p2")).toHaveLength(1);
  });

  it("fails as the cards load when params.max can't run", () => {
    const load = (effect: Effect) => () => createRoomEngine(defsWith({ purge: effect }));
    expect(load(discardDestroy())).not.toThrow();
    expect(load(discardDestroy({ max: 0 }))).toThrow(/card "hero_purge": field "effect.params.max": must be a whole number above 0/);
    expect(load(discardDestroy({ max: 1.5 }))).toThrow(/card "hero_purge": field "effect.params.max"/);
    expect(load({ op: "custom", handler: "discardUpToThenDestroyEach" })).toThrow(CardLoadError);
  });
});

describe("custom handler eachOtherWithClass", () => {
  const withClass = (params: Record<string, unknown>): Effect => ({ op: "custom", handler: "eachOtherWithClass", params });
  /** `player`'s hand is exactly `cards`; what they held goes to the discard pile. */
  const handOf = (state: GameState, player: string, ...cards: string[]) => {
    const p = state.players.find((q) => q.id === player)!;
    state.discardPile.push(...p.hand);
    p.hand = [];
    return give(state, player, ...cards);
  };

  it("discard: each other player with a hero of the class discards a card of their choice", () => {
    const e = engineWith({ press: withClass({ heroClass: "fighter", then: "discard" }) });
    let state = inParty(inParty(inParty(start(e, {}, 4), "p2", "hero_fighter#0"), "p3", "hero_bard#0"), "p4", "hero_fighter#1");
    state = handOf(handOf(handOf(state, "p2", "challenge#0", "challenge#1"), "p3", "hero_ranger#0"), "p4", "item_plain#0", "item_plain#1");
    // The controller's own fighter doesn't make them discard.
    state = inParty(state, "p1", "hero_fighter#2");
    const before = [...hand(state, "p1")];
    let s = rollHero(e, state, "press").state;
    expect(decision(s)).toMatchObject({ player: "p2", kind: "chooseCardFromHand", discard: true });
    s = answer(e, s, "challenge#1").state;
    // p3 has no fighter, so p4 is next.
    expect(decision(s)).toMatchObject({ player: "p4", kind: "chooseCardFromHand", discard: true });
    const r = answer(e, s, "item_plain#0");
    expect(hand(r.state, "p2")).toEqual(["challenge#0"]);
    expect(hand(r.state, "p3")).toEqual(["hero_ranger#0"]);
    expect(hand(r.state, "p4")).toEqual(["item_plain#1"]);
    expect(hand(r.state, "p1")).toEqual(before);
    expect(r.events).toContainEqual({ type: "CARD_DISCARDED", player: "p4", card: { id: "item_plain#0", def: "item_plain" } });
    expect(r.state.pendingDecision).toBeNull();
    expect(r.state.phase).toEqual({ kind: "action" });
  });

  it("pull: the controller pulls a card from each at random, a Mask counting, and skips an empty hand", () => {
    const e = engineWith({ pick: withClass({ heroClass: "thief", then: "pull" }) });
    let state = equip(inParty(start(e, {}, 4), "p2", "hero_bard#0"), "hero_bard#0", "item_mask_thief#0");
    state = inParty(inParty(state, "p3", "hero_fighter#0"), "p4", "hero_thief#0");
    state = handOf(handOf(handOf(state, "p2", "challenge#0"), "p3", "challenge#1"), "p4");
    const r = rollHero(e, state, "pick");
    expect(r.state.pendingDecision).toBeNull();
    expect(r.events.filter((ev) => ev.type === "CARD_PULLED")).toEqual([
      { type: "CARD_PULLED", player: "p1", from: "p2", card: { id: "challenge#0", def: "challenge" } },
    ]);
    expect(hand(r.state, "p1")).toContain("challenge#0");
    expect(hand(r.state, "p3")).toEqual(["challenge#1"]);
  });

  it("does nothing when no other player has a hero of the class", () => {
    const e = engineWith({ press: withClass({ heroClass: "guardian", then: "discard" }) });
    const r = rollHero(e, inParty(start(e), "p2", "hero_fighter#0"), "press");
    expect(r.events.map((ev) => ev.type)).toEqual(["DICE_ROLLED", "ROLL_RESOLVED"]);
    expect(r.state.pendingDecision).toBeNull();
  });

  it("fails as the cards load when its params can't run", () => {
    const load = (effect: Effect) => () => createRoomEngine(defsWith({ press: effect }));
    expect(load(withClass({ heroClass: "fighter", then: "pull" }))).not.toThrow();
    expect(load(withClass({ heroClass: "knight", then: "pull" }))).toThrow(/card "hero_press": field "effect.params.heroClass": must be one of/);
    expect(load(withClass({ heroClass: "fighter", then: "steal" }))).toThrow(/card "hero_press": field "effect.params.then": must be one of "discard", "pull"/);
    expect(load({ op: "custom", handler: "eachOtherWithClass" })).toThrow(CardLoadError);
  });
});

describe("custom handler lookTopTakeOne", () => {
  const lookTake = (params: Record<string, unknown> = { count: 3 }): Effect => ({ op: "custom", handler: "lookTopTakeOne", params });
  /** The main deck is exactly `cards`, top first; the rest of it goes to the discard pile. */
  const deckOf = (state: GameState, ...cards: string[]) => {
    for (const p of state.players) p.hand = p.hand.filter((c) => !cards.includes(c));
    state.discardPile = [...state.discardPile, ...state.mainDeck].filter((c) => !cards.includes(c));
    state.mainDeck = [...cards];
    return state;
  };

  it("the controller takes one of the top cards, then puts the others back on top in the order they pick", () => {
    const e = engineWith({ scout: lookTake() });
    const state = deckOf(start(e), "challenge#0", "hero_bard#0", "item_plain#0", "challenge#1");
    let s = rollHero(e, state, "scout").state;
    expect(decision(s)).toMatchObject({ player: "p1", kind: "chooseCard", discard: false });
    expect(decision(s).options.map((o) => o.id).sort()).toEqual(["challenge#0", "hero_bard#0", "item_plain#0"]);
    // Only the controller sees the cards they look at.
    expect(e.getPlayerView(s, "p2").pendingDecision).toEqual({ player: "p1" });
    let r = answer(e, s, "hero_bard#0");
    expect(hand(r.state, "p1")).toContain("hero_bard#0");
    expect(r.events).toContainEqual({ type: "CARD_SEARCHED", player: "p1", from: "mainDeck", card: { id: "hero_bard#0", def: "hero_bard" } });
    expect(e.getPlayerEvents(r.events, "p2")).toContainEqual({ type: "CARD_SEARCHED", player: "p1", from: "mainDeck" });
    s = r.state;
    expect(decision(s)).toMatchObject({ player: "p1", kind: "chooseCard" });
    expect(decision(s).options.map((o) => o.id).sort()).toEqual(["challenge#0", "item_plain#0"]);
    // The first card picked goes on top; the last needs no pick.
    r = answer(e, s, "item_plain#0");
    expect(r.state.pendingDecision).toBeNull();
    expect(r.state.mainDeck).toEqual(["item_plain#0", "challenge#0", "challenge#1"]);
    expect(r.state.phase).toEqual({ kind: "action" });
  });

  it("looks at the number of cards params.count names", () => {
    const e = engineWith({ scout: lookTake({ count: 2 }) });
    const state = deckOf(start(e), "challenge#0", "hero_bard#0", "item_plain#0");
    const s = rollHero(e, state, "scout").state;
    expect(decision(s).options.map((o) => o.id).sort()).toEqual(["challenge#0", "hero_bard#0"]);
    const r = answer(e, s, "challenge#0");
    expect(r.state.pendingDecision).toBeNull();
    expect(r.state.mainDeck).toEqual(["hero_bard#0", "item_plain#0"]);
  });

  it("a short deck gets the discard pile shuffled under it, as a draw would", () => {
    const e = engineWith({ scout: lookTake() });
    const state = deckOf(start(e), "challenge#0");
    // The hero that rolls goes into the party, not the deck.
    const pile = state.discardPile.filter((c) => c !== "hero_scout#0");
    const r0 = rollHero(e, state, "scout");
    expect(r0.events.map((ev) => ev.type)).toContain("DECK_RESHUFFLED");
    const s = r0.state;
    const options = decision(s).options.map((o) => o.id);
    expect(options).toHaveLength(3);
    expect(options).toContain("challenge#0");
    // The cards still in the deck stay on top.
    expect(s.mainDeck[0]).toBe("challenge#0");
    expect(s.discardPile).toEqual([]);
    expect([...s.mainDeck].sort()).toEqual([...pile, "challenge#0"].sort());
  });

  it("with no reshuffle, looks at what the deck has, and nothing when it is empty", () => {
    const e = engineWith({ scout: lookTake() });
    let r = rollHero(e, deckOf(start(e, { reshuffleDiscardWhenDeckEmpty: false }), "challenge#0", "hero_bard#0"), "scout");
    expect(decision(r.state).options.map((o) => o.id).sort()).toEqual(["challenge#0", "hero_bard#0"]);
    r = answer(e, r.state, "challenge#0");
    expect(r.state.pendingDecision).toBeNull();
    expect(r.state.mainDeck).toEqual(["hero_bard#0"]);

    r = rollHero(e, deckOf(start(e, { reshuffleDiscardWhenDeckEmpty: false })), "scout");
    expect(r.state.pendingDecision).toBeNull();
    expect(r.state.phase).toEqual({ kind: "action" });
  });

  it("fails as the cards load when its params can't run", () => {
    const load = (effect: Effect) => () => createRoomEngine(defsWith({ scout: effect }));
    expect(load(lookTake())).not.toThrow();
    expect(load(lookTake({ count: 0 }))).toThrow(/card "hero_scout": field "effect.params.count": must be a whole number above 0/);
    expect(load({ op: "custom", handler: "lookTopTakeOne" })).toThrow(CardLoadError);
  });
});

describe("custom handler drawPlayIfType", () => {
  const drawPlay = (params: Record<string, unknown> = { count: 2, cardType: "item" }): Effect => ({ op: "custom", handler: "drawPlayIfType", params });
  const MAGIC = { id: "magic_plain", type: "magic", name: "Plain magic", text: "", copies: 1, effect: { op: "draw", who: "self", amount: 1 } };
  const withEffect = (params?: Record<string, unknown>) => engineWith({ quick: drawPlay(params) }, 0, [MAGIC]);
  /** The main deck starts with `cards`, taken from wherever they are. */
  const deckTop = (state: GameState, ...cards: string[]) => {
    for (const p of state.players) p.hand = p.hand.filter((c) => !cards.includes(c));
    state.discardPile = state.discardPile.filter((c) => !cards.includes(c));
    state.mainDeck = [...cards, ...state.mainDeck.filter((c) => !cards.includes(c))];
    return state;
  };
  const drawn = (events: GameEvent[]) => events.filter((ev) => ev.type === "CARD_DRAWN");

  it("draws, then the controller may play a drawn card of the named type for free, open to a Challenge", () => {
    const e = withEffect();
    const state = deckTop(start(e), "hero_bard#0", "item_plain#0");
    const r0 = rollHero(e, state, "quick");
    expect(drawn(r0.events)).toHaveLength(2);
    let s = r0.state;
    expect(decision(s)).toMatchObject({ player: "p1", kind: "confirmOptional" });

    // The only drawn item, and the only hero it can go on, need no pick.
    const r = answer(e, s, "accept");
    expect(r.events).toContainEqual({ type: "CHALLENGE_WINDOW_OPENED", player: "p1", card: { id: "item_plain#0", def: "item_plain" } });
    s = passAll(e, r.state).state;
    expect(party(s, "p1").find((h) => h.instanceId === "hero_quick#0")?.equippedItem).toBe("item_plain#0");
    expect(hand(s, "p1")).toContain("hero_bard#0");
    // 3 AP, 1 spent on the roll and none on the free play.
    expect(s.actionPoints).toBe(2);
    expect(s.phase).toEqual({ kind: "action" });
  });

  it("declining plays nothing and keeps the card in hand", () => {
    const e = withEffect();
    const state = deckTop(start(e), "hero_bard#0", "item_plain#0");
    const r = answer(e, rollHero(e, state, "quick").state, "decline");
    expect(r.state.pendingDecision).toBeNull();
    expect(hand(r.state, "p1")).toContain("item_plain#0");
    expect(r.state.stack).toEqual([]);
  });

  it("with several drawn cards of the type, the controller picks which, then the hero an item goes on", () => {
    const e = withEffect();
    const state = inParty(deckTop(start(e), "item_plain#0", "item_plain#1"), "p1", "hero_bard#0");
    let s = answer(e, rollHero(e, state, "quick").state, "accept").state;
    expect(decision(s)).toMatchObject({ player: "p1", kind: "chooseCardFromHand", discard: false });
    expect(decision(s).options.map((o) => o.id)).toEqual(["item_plain#0", "item_plain#1"]);
    s = answer(e, s, "item_plain#1").state;
    expect(decision(s)).toMatchObject({ player: "p1", kind: "chooseHero" });
    expect(decision(s).options.map((o) => o.id)).toEqual(["hero_bard#0", "hero_quick#0"]);
    s = passAll(e, answer(e, s, "hero_bard#0").state).state;
    expect(party(s, "p1").find((h) => h.instanceId === "hero_bard#0")?.equippedItem).toBe("item_plain#1");
    expect(hand(s, "p1")).toContain("item_plain#0");
  });

  it("asks nothing when no drawn card is of the type, even if one already in hand is", () => {
    const e = withEffect();
    const state = give(deckTop(start(e), "hero_bard#0", "challenge#0"), "p1", "item_plain#0");
    const r = rollHero(e, state, "quick");
    expect(drawn(r.events)).toHaveLength(2);
    expect(r.state.pendingDecision).toBeNull();
    expect(hand(r.state, "p1")).toContain("item_plain#0");
  });

  it("asks nothing when the drawn card can't be played, as an item with no hero to go on", () => {
    const e = withEffect();
    const state = equip(inParty(deckTop(start(e), "item_plain#0", "challenge#0"), "p1", "hero_quick#0"), "hero_quick#0", "item_plain#1");
    // Rolled by hand: rollHero would put the hero back in the party without its item.
    const r = passAll(e, act(e, dice(state, 4, 3), { type: "ROLL_HERO_EFFECT", player: "p1", hero: "hero_quick#0" }).state);
    expect(r.state.pendingDecision).toBeNull();
    expect(hand(r.state, "p1")).toContain("item_plain#0");
  });

  it("with params.thenDraw, draws that many more once the played card resolves", () => {
    const e = withEffect({ count: 1, cardType: "magic", thenDraw: 1 });
    const state = deckTop(start(e), "magic_plain#0", "challenge#0", "hero_bard#0");
    const asked = rollHero(e, state, "quick");
    expect(drawn(asked.events)).toHaveLength(1);
    const r = passAll(e, answer(e, asked.state, "accept").state);
    expect(r.events.filter((ev) => ev.type === "MAGIC_PLAYED" || ev.type === "CARD_DRAWN").map((ev) => ev.type)).toEqual([
      "MAGIC_PLAYED",
      "CARD_DRAWN",
      "CARD_DRAWN",
    ]);
    expect(hand(r.state, "p1")).toEqual(expect.arrayContaining(["challenge#0", "hero_bard#0"]));
    expect(r.state.discardPile).toContain("magic_plain#0");
  });

  it("with params.thenDraw, declining draws nothing more", () => {
    const e = withEffect({ count: 1, cardType: "magic", thenDraw: 1 });
    const state = deckTop(start(e), "magic_plain#0", "challenge#0");
    const r = answer(e, rollHero(e, state, "quick").state, "decline");
    expect(drawn(r.events)).toHaveLength(0);
    expect(hand(r.state, "p1")).toContain("magic_plain#0");
    expect(hand(r.state, "p1")).not.toContain("challenge#0");
  });

  it("with params.thenDraw, still draws when a Challenge stops the played card", () => {
    const e = withEffect({ count: 1, cardType: "magic", thenDraw: 1 });
    const state = give(deckTop(start(e), "magic_plain#0", "hero_bard#0"), "p2", "challenge#0");
    const rolled = act(e, dice(inParty(state, "p1", "hero_quick#0"), 4, 3), { type: "ROLL_HERO_EFFECT", player: "p1", hero: "hero_quick#0" });
    const asked = passWindow(e, rolled.state).state;
    const played = answer(e, asked, "accept").state;
    expect(awaiting(e, played)).toEqual(["p2", "p3"]);
    const challenged = act(e, dice(played, 6, 6, 1, 1), { type: "PLAY_CHALLENGE", player: "p2", card: "challenge#0" }).state;
    const r = passAll(e, challenged);
    expect(r.events).toContainEqual(expect.objectContaining({ type: "CHALLENGE_RESOLVED", succeeded: true }));
    expect(r.events.map((ev) => ev.type)).not.toContain("MAGIC_PLAYED");
    expect(hand(r.state, "p1")).toContain("hero_bard#0");
  });

  it("fails as the cards load when its params can't run", () => {
    const load = (effect: Effect) => () => createRoomEngine(defsWith({ quick: effect }));
    expect(load(drawPlay())).not.toThrow();
    expect(load(drawPlay({ count: 1, cardType: "magic", thenDraw: 1 }))).not.toThrow();
    expect(load(drawPlay({ count: 0, cardType: "item" }))).toThrow(/card "hero_quick": field "effect.params.count": must be a whole number above 0/);
    expect(load(drawPlay({ count: 1, cardType: "items" }))).toThrow(/card "hero_quick": field "effect.params.cardType"/);
    expect(load(drawPlay({ count: 1, cardType: "item", thenDraw: 0 }))).toThrow(/card "hero_quick": field "effect.params.thenDraw": must be a whole number above 0/);
    expect(load({ op: "custom", handler: "drawPlayIfType" })).toThrow(CardLoadError);
  });
});

describe("custom handler drawUntilHandSize", () => {
  const drawUntil = (params: Record<string, unknown> = { size: 7 }): Effect => ({ op: "custom", handler: "drawUntilHandSize", params });
  const withEffect = (params?: Record<string, unknown>) => engineWith({ quick: drawUntil(params) });
  const drawn = (events: GameEvent[]) => events.filter((ev) => ev.type === "CARD_DRAWN");
  /** p1's hand keeps only its first `size` cards; the rest go under the main deck. */
  const handOf = (state: GameState, size: number) => {
    const p = state.players.find((pl) => pl.id === "p1")!;
    state.mainDeck = [...state.mainDeck, ...p.hand.slice(size)];
    p.hand = p.hand.slice(0, size);
    return state;
  };

  it("draws until the controller's hand holds params.size cards, with no Decision", () => {
    const e = withEffect();
    const r = rollHero(e, handOf(start(e), 3), "quick");
    expect(drawn(r.events)).toHaveLength(4);
    expect(hand(r.state, "p1")).toHaveLength(7);
    expect(r.state.pendingDecision).toBeNull();
    expect(r.state.stack).toEqual([]);
  });

  it("draws nothing when the hand already holds params.size cards or more", () => {
    const e = withEffect({ size: 2 });
    const r = rollHero(e, handOf(start(e), 3), "quick");
    expect(drawn(r.events)).toHaveLength(0);
    expect(hand(r.state, "p1")).toHaveLength(3);
    expect(r.state.stack).toEqual([]);
  });

  it("with too few cards left to draw, draws what there is", () => {
    const e = withEffect();
    const state = handOf(start(e), 1);
    state.mainDeck = state.mainDeck.slice(0, 2);
    state.discardPile = [];
    const r = rollHero(e, state, "quick");
    expect(drawn(r.events)).toHaveLength(2);
    expect(hand(r.state, "p1")).toHaveLength(3);
    expect(r.state.stack).toEqual([]);
  });

  it("fails as the cards load when its params can't run", () => {
    const load = (effect: Effect) => () => createRoomEngine(defsWith({ quick: effect }));
    expect(load(drawUntil())).not.toThrow();
    expect(load(drawUntil({ size: 0 }))).toThrow(/card "hero_quick": field "effect.params.size": must be a whole number above 0/);
    expect(load(drawUntil({ size: 2.5 }))).toThrow(/card "hero_quick": field "effect.params.size": must be a whole number above 0/);
    expect(load({ op: "custom", handler: "drawUntilHandSize" })).toThrow(CardLoadError);
  });
});

describe("custom handler destroyKeepItem", () => {
  const plunder: Effect = { op: "custom", handler: "destroyKeepItem" };

  it("destroys another player's hero, chosen by the controller; its item goes to the controller's hand", () => {
    const e = engineWith({ plunder });
    const state = equip(inParty(inParty(start(e), "p2", "hero_bard#0"), "p3", "hero_fighter#0"), "hero_fighter#0", "item_plain#0");
    const s = rollHero(e, state, "plunder").state;
    const d = decision(s);
    expect(d).toMatchObject({ player: "p1", kind: "chooseHero", prompt: "Choose a hero to destroy", discard: false });
    expect(d.options.map((o) => o.id)).toEqual(["hero_bard#0", "hero_fighter#0"]);

    const before = s.discardPile.length;
    const r = answer(e, s, "hero_fighter#0");
    expect(r.events).toEqual([
      {
        type: "HERO_DESTROYED",
        player: "p1",
        owner: "p3",
        hero: { id: "hero_fighter#0", def: "hero_fighter" },
        item: { id: "item_plain#0", def: "item_plain" },
        itemTo: "p1",
      },
    ]);
    expect(party(r.state, "p3")).toEqual([]);
    expect(r.state.discardPile.slice(before)).toEqual(["hero_fighter#0"]);
    expect(hand(r.state, "p1")).toContain("item_plain#0");
    expect(r.state.pendingDecision).toBeNull();
    expect(r.state.phase).toEqual({ kind: "action" });
  });

  it("destroys a hero with no item like a plain destroy", () => {
    const e = engineWith({ plunder });
    const state = inParty(start(e), "p2", "hero_bard#0");
    const handBefore = hand(state, "p1").length;
    const r = rollHero(e, state, "plunder");
    expect(r.events.at(-1)).toEqual({ type: "HERO_DESTROYED", player: "p1", owner: "p2", hero: { id: "hero_bard#0", def: "hero_bard" }, item: null });
    expect(r.state.discardPile.at(-1)).toBe("hero_bard#0");
    expect(hand(r.state, "p1")).toHaveLength(handBefore);
  });

  it("does nothing when no other player has a hero", () => {
    const e = engineWith({ plunder });
    const r = rollHero(e, start(e), "plunder");
    expect(r.events.map((ev) => ev.type)).toEqual(["DICE_ROLLED", "ROLL_RESOLVED"]);
    expect(r.state.pendingDecision).toBeNull();
  });
});

describe("custom handler lookAtHandTakeOne", () => {
  const peek: Effect = { op: "custom", handler: "lookAtHandTakeOne" };
  /** `player`'s hand is exactly `cards`; what they held goes to the discard pile. */
  const handOf = (state: GameState, player: string, ...cards: string[]) => {
    const p = state.players.find((q) => q.id === player)!;
    state.discardPile.push(...p.hand);
    p.hand = [];
    return give(state, player, ...cards);
  };

  it("the controller picks a player, sees their hand, and takes the card they choose from it", () => {
    const e = engineWith({ peek });
    const state = handOf(handOf(start(e), "p2", "hero_bard#0", "challenge#0"), "p3", "hero_fighter#0");
    let r = rollHero(e, state, "peek");
    let s = r.state;
    expect(decision(s)).toMatchObject({ player: "p1", kind: "choosePlayer", options: [{ id: "p2" }, { id: "p3" }] });
    r = answer(e, s, "p2");
    s = r.state;
    const cards = [
      { id: "hero_bard#0", def: "hero_bard" },
      { id: "challenge#0", def: "challenge" },
    ];
    expect(r.events).toContainEqual({ type: "HAND_SEEN", player: "p1", target: "p2", cards });
    // Only the looker and the hand's owner see its cards.
    expect(e.getPlayerEvents(r.events, "p3")).toContainEqual({ type: "HAND_SEEN", player: "p1", target: "p2" });
    expect(decision(s)).toMatchObject({ player: "p1", kind: "chooseCard", discard: false });
    expect(decision(s).options.map((o) => o.id).sort()).toEqual(["challenge#0", "hero_bard#0"]);
    expect(e.getPlayerView(s, "p3").pendingDecision).toEqual({ player: "p1" });
    r = answer(e, s, "challenge#0");
    s = r.state;
    expect(hand(s, "p1")).toContain("challenge#0");
    expect(hand(s, "p2")).toEqual(["hero_bard#0"]);
    expect(r.events).toContainEqual({ type: "CARD_PULLED", player: "p1", from: "p2", card: { id: "challenge#0", def: "challenge" } });
    expect(e.getPlayerEvents(r.events, "p3")).toContainEqual({ type: "CARD_PULLED", player: "p1", from: "p2" });
    // The hand is seen once, not again when the card is taken.
    expect(r.events.filter((ev) => ev.type === "HAND_SEEN")).toHaveLength(0);
    expect(s.pendingDecision).toBeNull();
    expect(s.phase).toEqual({ kind: "action" });
  });

  it("asks nobody whom when only one other player has cards", () => {
    const e = engineWith({ peek });
    const state = handOf(handOf(start(e), "p2"), "p3", "hero_fighter#0", "challenge#1");
    const s = rollHero(e, state, "peek").state;
    expect(decision(s)).toMatchObject({ player: "p1", kind: "chooseCard" });
    const r = answer(e, s, "hero_fighter#0");
    expect(hand(r.state, "p1")).toContain("hero_fighter#0");
    expect(hand(r.state, "p3")).toEqual(["challenge#1"]);
  });

  it("does nothing when no other player has cards", () => {
    const e = engineWith({ peek });
    const state = handOf(handOf(start(e), "p2"), "p3");
    const r = rollHero(e, state, "peek");
    expect(r.events.map((ev) => ev.type)).toEqual(["DICE_ROLLED", "ROLL_RESOLVED"]);
    expect(r.state.pendingDecision).toBeNull();
  });
});

describe("custom handler pullThenDiscardOneOfThem", () => {
  const snatch = (params: Record<string, unknown> = { count: 2 }): Effect => ({ op: "custom", handler: "pullThenDiscardOneOfThem", params });
  /** `player`'s hand is exactly `cards`; what they held goes to the discard pile. */
  const handOf = (state: GameState, player: string, ...cards: string[]) => {
    const p = state.players.find((q) => q.id === player)!;
    state.discardPile.push(...p.hand);
    p.hand = [];
    return give(state, player, ...cards);
  };
  const pulledIds = (events: GameEvent[]) =>
    events.flatMap((ev) => (ev.type === "CARD_PULLED" && ev.card !== undefined ? [ev.card.id] : []));

  it("pulls params.count cards from the chosen player, then the controller discards one of those cards", () => {
    const e = engineWith({ snatch: snatch() });
    const state = handOf(handOf(start(e), "p1", "hero_ranger#0"), "p2", "challenge#0", "challenge#1", "hero_bard#0");
    let s = rollHero(e, state, "snatch").state;
    expect(decision(s)).toMatchObject({ player: "p1", kind: "choosePlayer", options: [{ id: "p2" }, { id: "p3" }] });
    const r = answer(e, s, "p2");
    s = r.state;
    expect(r.events.map((ev) => ev.type)).toEqual(["CARD_PULLED", "CARD_PULLED"]);
    const pulled = pulledIds(r.events);
    expect(hand(s, "p2")).toHaveLength(1);
    // Only the cards just pulled may be discarded, not the rest of the hand.
    expect(decision(s)).toMatchObject({ player: "p1", kind: "chooseCardFromHand", discard: true });
    expect(decision(s).options.map((o) => o.id).sort()).toEqual([...pulled].sort());

    const d = answer(e, s, pulled[1]!);
    expect(d.events.map((ev) => ev.type)).toEqual(["CARD_DISCARDED"]);
    expect(d.events[0]).toMatchObject({ player: "p1", card: { id: pulled[1] } });
    expect(hand(d.state, "p1")).toEqual(expect.arrayContaining(["hero_ranger#0", pulled[0]!]));
    expect(hand(d.state, "p1")).not.toContain(pulled[1]);
    expect(d.state.discardPile.at(-1)).toBe(pulled[1]);
    expect(d.state.pendingDecision).toBeNull();
    expect(d.state.phase).toEqual({ kind: "action" });
  });

  it("discards the lone card pulled from a short hand without a Decision", () => {
    const e = engineWith({ snatch: snatch({ count: 3 }) });
    const state = handOf(start(e), "p2", "challenge#0");
    const r = answer(e, rollHero(e, state, "snatch").state, "p2");
    expect(r.events.map((ev) => ev.type)).toEqual(["CARD_PULLED", "CARD_DISCARDED"]);
    expect(hand(r.state, "p1")).not.toContain("challenge#0");
    expect(r.state.discardPile.at(-1)).toBe("challenge#0");
    expect(r.state.pendingDecision).toBeNull();
  });

  it("does nothing when no other player has cards", () => {
    const e = engineWith({ snatch: snatch() });
    const state = handOf(handOf(start(e), "p2"), "p3");
    const r = rollHero(e, state, "snatch");
    expect(r.events.map((ev) => ev.type)).toEqual(["DICE_ROLLED", "ROLL_RESOLVED"]);
    expect(r.state.pendingDecision).toBeNull();
  });

  it("fails as the cards load when params.count isn't a whole number above 0", () => {
    const load = (effect: Effect) => () => createRoomEngine(defsWith({ snatch: effect }));
    expect(load(snatch())).not.toThrow();
    expect(load(snatch({ count: 1.5 }))).toThrow(/card "hero_snatch": field "effect.params.count": must be a whole number above 0/);
    expect(load({ op: "custom", handler: "pullThenDiscardOneOfThem" })).toThrow(CardLoadError);
  });
});

describe("custom handler pullPlayIfType", () => {
  const pullPlay = (params: Record<string, unknown> = { cardType: "item" }): Effect => ({ op: "custom", handler: "pullPlayIfType", params });
  /** `player`'s hand is exactly `cards`; what they held goes to the discard pile. */
  const handOf = (state: GameState, player: string, ...cards: string[]) => {
    const p = state.players.find((q) => q.id === player)!;
    state.discardPile.push(...p.hand);
    p.hand = [];
    return give(state, player, ...cards);
  };

  it("pulls a card from the chosen player; if it is of the named type, the controller may play it for free, open to a Challenge", () => {
    const e = engineWith({ grab: pullPlay() });
    const state = handOf(handOf(start(e), "p2", "item_plain#0"), "p3", "challenge#0");
    let s = rollHero(e, state, "grab").state;
    expect(decision(s)).toMatchObject({ player: "p1", kind: "choosePlayer", options: [{ id: "p2" }, { id: "p3" }] });
    const r0 = answer(e, s, "p2");
    expect(r0.events).toContainEqual(expect.objectContaining({ type: "CARD_PULLED", player: "p1", from: "p2" }));
    s = r0.state;
    expect(decision(s)).toMatchObject({ player: "p1", kind: "confirmOptional" });

    // The only hero the item can go on needs no pick.
    const r = answer(e, s, "accept");
    expect(r.events).toContainEqual({ type: "CHALLENGE_WINDOW_OPENED", player: "p1", card: { id: "item_plain#0", def: "item_plain" } });
    s = passAll(e, r.state).state;
    expect(party(s, "p1").find((h) => h.instanceId === "hero_grab#0")?.equippedItem).toBe("item_plain#0");
    // 3 AP, 1 spent on the roll and none on the free play.
    expect(s.actionPoints).toBe(2);
    expect(s.stack).toEqual([]);
    expect(s.phase).toEqual({ kind: "action" });
  });

  it("declining keeps the pulled card in hand", () => {
    const e = engineWith({ grab: pullPlay() });
    const state = handOf(handOf(start(e), "p2", "item_plain#0"), "p3");
    const r = answer(e, rollHero(e, state, "grab").state, "decline");
    expect(hand(r.state, "p1")).toContain("item_plain#0");
    expect(r.state.pendingDecision).toBeNull();
    expect(r.state.stack).toEqual([]);
  });

  it("asks nothing when the pulled card isn't of the named type, even if one already in hand is", () => {
    const e = engineWith({ grab: pullPlay() });
    const state = give(handOf(handOf(start(e), "p2", "challenge#0"), "p3"), "p1", "item_plain#1");
    const r = rollHero(e, state, "grab");
    expect(r.events.map((ev) => ev.type)).toEqual(["DICE_ROLLED", "ROLL_RESOLVED", "CARD_PULLED"]);
    expect(hand(r.state, "p1")).toEqual(expect.arrayContaining(["challenge#0", "item_plain#1"]));
    expect(r.state.pendingDecision).toBeNull();
  });

  it("checks the type the card names in its params", () => {
    const e = engineWith({ grab: pullPlay({ cardType: "hero" }) });
    const state = handOf(handOf(start(e), "p2", "hero_bard#0"), "p3");
    let s = rollHero(e, state, "grab").state;
    expect(decision(s)).toMatchObject({ player: "p1", kind: "confirmOptional" });
    s = passAll(e, answer(e, s, "accept").state).state;
    expect(party(s, "p1").map((h) => h.instanceId)).toContain("hero_bard#0");
    expect(s.actionPoints).toBe(2);
  });

  it("does nothing when no other player has cards", () => {
    const e = engineWith({ grab: pullPlay() });
    const state = handOf(handOf(start(e), "p2"), "p3");
    const r = rollHero(e, state, "grab");
    expect(r.events.map((ev) => ev.type)).toEqual(["DICE_ROLLED", "ROLL_RESOLVED"]);
    expect(r.state.pendingDecision).toBeNull();
  });

  it("fails as the cards load when params.cardType isn't a card type", () => {
    const load = (effect: Effect) => () => createRoomEngine(defsWith({ grab: effect }));
    expect(load(pullPlay())).not.toThrow();
    expect(load(pullPlay({ cardType: "items" }))).toThrow(/card "hero_grab": field "effect.params.cardType": must be one of/);
    expect(load({ op: "custom", handler: "pullPlayIfType" })).toThrow(CardLoadError);
  });
});

describe("custom handler protectParty", () => {
  const protect = (against: unknown, until: unknown = "nextTurn"): Effect => ({ op: "custom", handler: "protectParty", params: { against, until } });
  type E = ReturnType<typeof engineWith>;
  /** `player` rolls their hero `hero_<name>#0` with a 7, put in their party first; it must be their turn. */
  const rollFor = (e: E, state: GameState, player: string, name: string) =>
    roll(e, dice(inParty(state, player, `hero_${name}#0`), 4, 3), { type: "ROLL_HERO_EFFECT", player, hero: `hero_${name}#0` });
  const endTurn = (e: E, state: GameState) => act(e, state, { type: "END_TURN", player: state.activePlayer }).state;

  it("against steal: until the controller's next turn, no hero in their party can be stolen, but they can still be destroyed", () => {
    const e = engineWith({ guard: protect("steal"), snatch: steal(), smash: destroy() });
    const r = rollHero(e, inParty(inParty(start(e), "p1", "hero_bard#0"), "p3", "hero_fighter#0"), "guard");
    expect(r.events.map((ev) => ev.type)).toEqual(["DICE_ROLLED", "ROLL_RESOLVED"]);
    expect(r.state.pendingDecision).toBeNull();
    let s = endTurn(e, r.state);
    expect(s.activePlayer).toBe("p2");

    // p3 is the only player with a hero to steal, so nobody is asked.
    const stolen = rollFor(e, s, "p2", "snatch");
    expect(stolen.events.at(-1)).toMatchObject({ type: "HERO_STOLEN", player: "p2", from: "p3", hero: { id: "hero_fighter#0" } });
    s = stolen.state;
    expect(party(s, "p1").map((h) => h.instanceId)).toEqual(["hero_bard#0", "hero_guard#0"]);

    s = rollFor(e, s, "p2", "smash").state;
    expect(decision(s).options.map((o) => o.id)).toEqual(["hero_bard#0", "hero_guard#0"]);
  });

  it("does nothing when every hero that could be stolen is protected", () => {
    const e = engineWith({ guard: protect("steal"), snatch: steal() });
    let s = endTurn(e, rollHero(e, start(e), "guard").state);
    const r = rollFor(e, s, "p2", "snatch");
    expect(r.events.map((ev) => ev.type)).toEqual(["DICE_ROLLED", "ROLL_RESOLVED"]);
    s = r.state;
    expect(s.pendingDecision).toBeNull();
    expect(party(s, "p1").map((h) => h.instanceId)).toEqual(["hero_guard#0"]);
  });

  it("against destroy: any destroy skips the controller's heroes, their own included, until their next turn starts", () => {
    const e = engineWith({ ward: protect("destroy"), smash: destroy({ owner: "any" }) });
    let s = inParty(inParty(start(e), "p1", "hero_bard#0"), "p2", "hero_fighter#0", "hero_ranger#0");
    s = rollHero(e, s, "ward").state;
    s = rollHero(e, s, "smash").state;
    expect(decision(s).options.map((o) => o.id)).toEqual(["hero_fighter#0", "hero_ranger#0"]);
    s = answer(e, s, "hero_fighter#0").state;

    s = endTurn(e, endTurn(e, endTurn(e, s)));
    expect(s.activePlayer).toBe("p1");
    s = rollHero(e, s, "smash").state;
    expect(decision(s).options.map((o) => o.id)).toEqual(["hero_bard#0", "hero_ranger#0", "hero_smash#0", "hero_ward#0"]);
  });

  it("covers heroes that join the party after it runs, and a destroy whose owner picks", () => {
    const e = engineWith({ ward: protect("destroy"), smash: destroy({ chosenBy: "owner" }) });
    let s = inParty(start(e), "p3", "hero_fighter#0");
    s = inParty(rollHero(e, s, "ward").state, "p1", "hero_bard#0");
    s = endTurn(e, s);
    s = inParty(s, "p3", "hero_ranger#0");
    s = rollFor(e, s, "p2", "smash").state;
    // Only p3 has a hero that can be destroyed, so nobody picks whose; p3 picks which.
    expect(decision(s)).toMatchObject({ player: "p3", kind: "chooseHero" });
    expect(decision(s).options.map((o) => o.id)).toEqual(["hero_fighter#0", "hero_ranger#0"]);
  });

  it("fails as the cards load when params.against or params.until is one it can't run with", () => {
    const load = (effect: Effect) => () => createRoomEngine(defsWith({ guard: effect }));
    expect(load(protect("steal"))).not.toThrow();
    expect(load(protect("destroy"))).not.toThrow();
    expect(load(protect("sacrifice"))).toThrow(/card "hero_guard": field "effect.params.against": must be one of "steal", "destroy"/);
    expect(load(protect("steal", "endOfTurn"))).toThrow(/card "hero_guard": field "effect.params.until": must be "nextTurn"/);
    expect(load({ op: "custom", handler: "protectParty" })).toThrow(CardLoadError);
  });
});

describe("custom handler returnCursedItem", () => {
  const lift: Effect = { op: "custom", handler: "returnCursedItem" };
  const curses = ["a", "b", "c"].map((x) => ({ id: `cursed_${x}`, type: "cursedItem", name: `Curse ${x}`, text: "", copies: 1 }));

  it("the controller picks a Cursed Item on a hero in their own party, which goes to their hand", () => {
    const e = engineWith({ lift }, 0, curses);
    let s = inParty(inParty(start(e), "p1", "hero_bard#0", "hero_fighter#0", "hero_ranger#0"), "p2", "hero_thief#0");
    s = equip(equip(s, "hero_bard#0", "cursed_a#0"), "hero_fighter#0", "cursed_b#0");
    s = equip(equip(s, "hero_ranger#0", "item_plain#0"), "hero_thief#0", "cursed_c#0");
    s = rollHero(e, s, "lift").state;
    expect(decision(s)).toMatchObject({ player: "p1", kind: "chooseCard", discard: false });
    expect(decision(s).options.map((o) => o.id)).toEqual(["cursed_a#0", "cursed_b#0"]);

    const r = answer(e, s, "cursed_b#0");
    expect(r.events).toEqual([
      { type: "ITEM_RETURNED", player: "p1", hero: { id: "hero_fighter#0", def: "hero_fighter" }, item: { id: "cursed_b#0", def: "cursed_b" } },
    ]);
    expect(hand(r.state, "p1")).toContain("cursed_b#0");
    expect(party(r.state, "p1").map((h) => h.equippedItem)).toEqual(["cursed_a#0", null, "item_plain#0", null]);
    expect(party(r.state, "p2")[0]!.equippedItem).toBe("cursed_c#0");
    expect(r.state.phase).toEqual({ kind: "action" });
  });

  it("with one Cursed Item in the party, returns it without asking", () => {
    const e = engineWith({ lift }, 0, curses);
    const s = equip(inParty(start(e), "p1", "hero_bard#0"), "hero_bard#0", "cursed_a#0");
    const r = rollHero(e, s, "lift");
    expect(r.state.pendingDecision).toBeNull();
    expect(r.events.at(-1)).toMatchObject({ type: "ITEM_RETURNED", player: "p1", item: { id: "cursed_a#0" } });
    expect(hand(r.state, "p1")).toContain("cursed_a#0");
    expect(party(r.state, "p1")[0]!.equippedItem).toBeNull();
  });

  it("does nothing when no hero in the controller's party has a Cursed Item, even if another player's does", () => {
    const e = engineWith({ lift }, 0, curses);
    let s = inParty(inParty(start(e), "p1", "hero_bard#0"), "p2", "hero_thief#0");
    s = equip(equip(s, "hero_bard#0", "item_plain#0"), "hero_thief#0", "cursed_a#0");
    const r = rollHero(e, s, "lift");
    expect(r.events.map((ev) => ev.type)).toEqual(["DICE_ROLLED", "ROLL_RESOLVED"]);
    expect(r.state.pendingDecision).toBeNull();
    expect(party(r.state, "p1")[0]!.equippedItem).toBe("item_plain#0");
    expect(party(r.state, "p2")[0]!.equippedItem).toBe("cursed_a#0");
  });
});

describe("custom handler cannotBeChallenged", () => {
  const unchallengeable = (until: unknown = "endOfTurn"): Effect => ({ op: "custom", handler: "cannotBeChallenged", params: { until } });
  const endTurn = (e: ReturnType<typeof engineWith>, state: GameState) => act(e, state, { type: "END_TURN", player: state.activePlayer }).state;

  it("for the rest of the controller's turn, cards they play open no Challenge Window, even with Challenges in other hands", () => {
    const e = engineWith({ steady: unchallengeable() });
    const r = rollHero(e, give(start(e, { freeRollOnHeroPlay: false }), "p2", "challenge#0"), "steady");
    expect(r.events.map((ev) => ev.type)).toEqual(["DICE_ROLLED", "ROLL_RESOLVED"]);
    expect(r.state.pendingDecision).toBeNull();

    const played = act(e, give(r.state, "p1", "hero_bard#0"), { type: "PLAY_HERO", player: "p1", card: "hero_bard#0" });
    expect(played.events).toEqual([{ type: "HERO_PLAYED", player: "p1", card: { id: "hero_bard#0", def: "hero_bard" } }]);
    expect(party(played.state, "p1").map((h) => h.instanceId)).toContain("hero_bard#0");
    expect(e.getLegalActions(played.state, "p2")).toEqual([]);
  });

  it("ends with the turn: other players' cards stay open to Challenges, and the controller's are again from their next turn", () => {
    const e = engineWith({ steady: unchallengeable() });
    let s = endTurn(e, rollHero(e, start(e, { freeRollOnHeroPlay: false }), "steady").state);
    const other = act(e, give(s, "p2", "hero_bard#0"), { type: "PLAY_HERO", player: "p2", card: "hero_bard#0" });
    expect(other.events.map((ev) => ev.type)).toEqual(["CHALLENGE_WINDOW_OPENED"]);
    s = endTurn(e, endTurn(e, passAll(e, other.state).state));
    expect(s.activePlayer).toBe("p1");
    const mine = act(e, give(s, "p1", "hero_ranger#0"), { type: "PLAY_HERO", player: "p1", card: "hero_ranger#0" });
    expect(mine.events.map((ev) => ev.type)).toEqual(["CHALLENGE_WINDOW_OPENED"]);
  });

  it("fails as the cards load when params.until is one it can't run with", () => {
    const load = (effect: Effect) => () => createRoomEngine(defsWith({ steady: effect }));
    expect(load(unchallengeable())).not.toThrow();
    expect(load({ op: "custom", handler: "cannotBeChallenged" })).not.toThrow();
    expect(load(unchallengeable("nextTurn"))).toThrow(/card "hero_steady": field "effect.params.until": must be "endOfTurn"/);
  });
});

describe("custom handler rollBonusThisTurn", () => {
  const boost = (value: unknown): Effect => ({ op: "custom", handler: "rollBonusThisTurn", params: { value } });
  const endTurn = (e: ReturnType<typeof engineWith>, state: GameState) => act(e, state, { type: "END_TURN", player: state.activePlayer }).state;
  const bonuses = (events: GameEvent[], player = "p1") =>
    events.flatMap((ev) => (ev.type === "DICE_ROLLED" && ev.player === player ? [ev.bonus] : []));

  it("adds params.value to every roll the controller makes this turn, Challenge rolls too, and several stack; no Decision", () => {
    const e = engineWith({ small: boost(2), big: boost(3) });
    const first = rollHero(e, start(e, { freeRollOnHeroPlay: false }), "small");
    expect(first.state.pendingDecision).toBeNull();
    expect(bonuses(first.events)).toEqual([0]);

    const second = roll(e, dice(inParty(first.state, "p1", "hero_big#0"), 4, 3), { type: "ROLL_HERO_EFFECT", player: "p1", hero: "hero_big#0" });
    expect(bonuses(second.events)).toEqual([2]);
    expect(second.events.find((ev) => ev.type === "DICE_ROLLED")).toMatchObject({ dice: [4, 3], bonus: 2, total: 9 });

    const played = act(e, give(give(second.state, "p1", "hero_bard#0"), "p2", "challenge#0"), { type: "PLAY_HERO", player: "p1", card: "hero_bard#0" });
    const challenged = act(e, dice(played.state, 1, 1, 1, 1), { type: "PLAY_CHALLENGE", player: "p2", card: "challenge#0" });
    expect(bonuses(challenged.events, "p1")).toEqual([5]);
    expect(bonuses(challenged.events, "p2")).toEqual([0]);
  });

  it("ends with the turn: no other player gets it, and the controller's next turn starts without it", () => {
    const e = engineWith({ small: boost(2), plain: { op: "draw", who: "self", amount: 1 } });
    let s = endTurn(e, rollHero(e, start(e, { freeRollOnHeroPlay: false }), "small").state);
    expect(s.activePlayer).toBe("p2");
    const other = roll(e, dice(inParty(s, "p2", "hero_bard#0"), 4, 3), { type: "ROLL_HERO_EFFECT", player: "p2", hero: "hero_bard#0" });
    expect(bonuses(other.events, "p2")).toEqual([0]);
    s = endTurn(e, endTurn(e, other.state));
    expect(s.activePlayer).toBe("p1");
    const mine = roll(e, dice(inParty(s, "p1", "hero_plain#0"), 4, 3), { type: "ROLL_HERO_EFFECT", player: "p1", hero: "hero_plain#0" });
    expect(bonuses(mine.events)).toEqual([0]);
  });

  it("fails as the cards load when params.value isn't a whole number", () => {
    const load = (effect: Effect) => () => createRoomEngine(defsWith({ small: effect }));
    expect(load(boost(2))).not.toThrow();
    expect(load({ op: "custom", handler: "rollBonusThisTurn" })).toThrow(/card "hero_small": field "effect.params.value": must be a whole number above 0/);
    expect(load(boost(0))).toThrow(/field "effect.params.value": must be a whole number above 0/);
    expect(load(boost(1.5))).toThrow(/field "effect.params.value": must be a whole number above 0/);
  });
});

describe("custom handler doNothing", () => {
  const nothing: Effect = { op: "custom", handler: "doNothing" };

  it("a successful roll resolves with nothing changed: no Decision, no events past the roll", () => {
    const e = engineWith({ idle: nothing });
    const s = start(e, { freeRollOnHeroPlay: false });
    const hands = s.players.map((p) => [...p.hand]);
    const r = rollHero(e, s, "idle");
    expect(r.events.map((ev) => ev.type)).toEqual(["DICE_ROLLED", "ROLL_RESOLVED"]);
    expect(r.state.pendingDecision).toBeNull();
    expect(r.state.stack).toEqual([]);
    expect(r.state.players.map((p) => p.hand)).toEqual(hands);
  });

  it("fails as the cards load when it is given params", () => {
    const load = (effect: Effect) => () => createRoomEngine(defsWith({ idle: effect }));
    expect(load(nothing)).not.toThrow();
    expect(load({ ...nothing, params: {} })).not.toThrow();
    expect(load({ ...nothing, params: { count: 1 } })).toThrow(/card "hero_idle": field "effect.params": doNothing takes no params/);
  });
});
