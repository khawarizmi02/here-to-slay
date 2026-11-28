import { describe, expect, it } from "vitest";
import type { Effect } from "@here-to-slay/cards";
import type { GameState } from "../src/index.js";
import { act, answer, awaiting, decision, dice, engineWith, give, hand, inParty, party, passAll, passWindow, rollHero, start } from "./scenario.js";

/** Moves `cards` onto the top of the discard pile, from wherever they are. */
function discarded(state: GameState, ...cards: string[]): GameState {
  for (const card of cards) {
    give(state, "p1", card);
    hand(state, "p1").splice(hand(state, "p1").indexOf(card), 1);
    state.discardPile.push(card);
  }
  return state;
}

describe("gainAP", () => {
  it("adds action points to the active player's turn, even past the per-turn amount", () => {
    const e = engineWith({ hasty: { op: "gainAP", amount: 2 } });
    const r = rollHero(e, start(e), "hasty");
    // 3 AP, 1 spent on the roll, 2 gained.
    expect(r.state.actionPoints).toBe(4);
    expect(r.events).toContainEqual({ type: "ACTION_POINTS_GAINED", player: "p1", amount: 2 });
  });
});

describe("tradeHands", () => {
  it("swaps the two players' hands, the other picked as a Decision", () => {
    const e = engineWith({ trader: { op: "tradeHands", a: "self", b: { choose: "other" } } });
    const asked = rollHero(e, start(e), "trader").state;
    expect(decision(asked)).toMatchObject({ player: "p1", kind: "choosePlayer", options: [{ id: "p2" }, { id: "p3" }] });
    const mine = [...hand(asked, "p1")];
    const theirs = [...hand(asked, "p2")];
    const r = answer(e, asked, "p2");
    expect(hand(r.state, "p1")).toEqual(theirs);
    expect(hand(r.state, "p2")).toEqual(mine);
    expect(r.events).toContainEqual({ type: "HANDS_TRADED", a: "p1", b: "p2" });
  });
});

describe("lookAtHand", () => {
  it("shows the target's hand to the viewer and the target only", () => {
    const e = engineWith({ peeker: { op: "lookAtHand", viewer: "self", target: { choose: "otherWithCards" } } });
    const asked = rollHero(e, start(e), "peeker").state;
    expect(decision(asked)).toMatchObject({ player: "p1", kind: "choosePlayer", options: [{ id: "p2" }, { id: "p3" }] });
    const r = answer(e, asked, "p2");
    const cards = [...hand(r.state, "p2")].map((id) => ({ id, def: r.state.cards[id] }));
    const seen = { type: "HAND_SEEN", player: "p1", target: "p2", cards };
    expect(e.getPlayerEvents(r.events, "p1")).toContainEqual(seen);
    expect(e.getPlayerEvents(r.events, "p2")).toContainEqual(seen);
    expect(e.getPlayerEvents(r.events, "p3")).toContainEqual({ type: "HAND_SEEN", player: "p1", target: "p2" });
    expect(e.getPlayerEvents(r.events, "spectator")).toContainEqual({ type: "HAND_SEEN", player: "p1", target: "p2" });
    // Looking moves nothing.
    expect(hand(r.state, "p2")).toEqual(hand(asked, "p2"));
  });
});

describe("searchDiscard", () => {
  const SEARCH: Extract<Effect, { op: "searchDiscard" }> = { op: "searchDiscard", who: "self", filter: { types: ["hero"] }, amount: 1 };

  it("takes a card that fits the filter from the discard pile into the hand, picked as a Decision", () => {
    const e = engineWith({ digger: SEARCH });
    const state = discarded(start(e), "hero_bard#0", "item_plain#0", "hero_fighter#0");
    const asked = rollHero(e, state, "digger").state;
    expect(decision(asked)).toMatchObject({ player: "p1", kind: "chooseCard", discard: false, options: [{ id: "hero_bard#0" }, { id: "hero_fighter#0" }] });
    const r = answer(e, asked, "hero_fighter#0");
    expect(hand(r.state, "p1")).toContain("hero_fighter#0");
    expect(r.state.discardPile).toEqual(["hero_bard#0", "item_plain#0"]);
    expect(r.events).toContainEqual({ type: "CARD_SEARCHED", player: "p1", from: "discardPile", card: { id: "hero_fighter#0", def: "hero_fighter" } });
  });

  it("takes as many as there are when fewer fit than the amount, and nothing when none do", () => {
    const e = engineWith({ digger: { ...SEARCH, amount: 2 } });
    const one = rollHero(e, discarded(start(e), "item_plain#0", "hero_bard#0"), "digger").state;
    expect(one.pendingDecision).toBeNull();
    expect(hand(one, "p1")).toContain("hero_bard#0");
    expect(one.discardPile).toEqual(["item_plain#0"]);

    const none = rollHero(e, discarded(start(e), "item_plain#0"), "digger").state;
    expect(none.discardPile).toEqual(["item_plain#0"]);
    expect(none.stack).toEqual([]);
  });

  it("matches a hero's class when the filter names one", () => {
    const e = engineWith({ digger: { op: "searchDiscard", who: "self", filter: { class: "fighter" }, amount: 1 } });
    const r = rollHero(e, discarded(start(e), "hero_bard#0", "hero_fighter#0"), "digger").state;
    expect(r.discardPile).toEqual(["hero_bard#0"]);
  });
});

describe("searchDeck", () => {
  it("takes a card that fits from the main deck, shows it only to the taker, then shuffles the deck", () => {
    const e = engineWith({ seeker: { op: "searchDeck", who: "self", filter: { class: "fighter" }, amount: 1 } });
    const state = start(e);
    const fighters = state.mainDeck.filter((c) => c.startsWith("hero_fighter#"));
    expect(fighters.length).toBeGreaterThan(1);
    const asked = rollHero(e, state, "seeker").state;
    expect(decision(asked)).toMatchObject({ player: "p1", kind: "chooseCard", options: [...fighters].sort().map((id) => ({ id })) });
    expect(e.getPlayerView(asked, "p2").pendingDecision).toEqual({ player: "p1" });

    const taken = fighters[1]!;
    const before = asked.mainDeck.filter((c) => c !== taken);
    const r = answer(e, asked, taken);
    expect(hand(r.state, "p1")).toContain(taken);
    expect([...r.state.mainDeck].sort()).toEqual([...before].sort());
    expect(r.state.mainDeck).not.toEqual(before);
    const searched = { type: "CARD_SEARCHED", player: "p1", from: "mainDeck" };
    expect(e.getPlayerEvents(r.events, "p1")).toContainEqual({ ...searched, card: { id: taken, def: "hero_fighter" } });
    expect(e.getPlayerEvents(r.events, "p2")).toContainEqual(searched);
  });
});

describe("playFromHand", () => {
  const PLAY_HERO: Extract<Effect, { op: "playFromHand" }> = { op: "playFromHand", who: "self", filter: { types: ["hero"] }, free: true };

  it("plays a hero that fits from the hand for free, picked as a Decision, and it is open to a Challenge", () => {
    const e = engineWith({ caller: PLAY_HERO });
    const state = give(start(e), "p1", "hero_bard#0", "hero_fighter#0", "item_plain#0");
    const asked = rollHero(e, state, "caller").state;
    expect(decision(asked)).toMatchObject({ player: "p1", kind: "chooseCardFromHand", discard: false });
    expect(decision(asked).options.map((o) => o.id)).toEqual(hand(asked, "p1").filter((c) => c.startsWith("hero_")).sort());

    const played = answer(e, asked, "hero_bard#0");
    expect(played.events).toContainEqual({ type: "CHALLENGE_WINDOW_OPENED", player: "p1", card: { id: "hero_bard#0", def: "hero_bard" } });
    expect(hand(played.state, "p1")).not.toContain("hero_bard#0");
    const r = passAll(e, played.state);
    expect(party(r.state, "p1").map((h) => h.instanceId)).toContain("hero_bard#0");
    // 3 AP, 1 spent on the roll and none on the free play.
    expect(r.state.actionPoints).toBe(2);
  });

  it("sends the card to the discard pile with no effect when a Challenge against it succeeds", () => {
    const e = engineWith({ caller: PLAY_HERO });
    const state = give(give(start(e), "p1", "hero_bard#0"), "p2", "challenge#0");
    for (const c of hand(state, "p1").filter((c) => c.startsWith("hero_") && c !== "hero_bard#0")) give(state, "p3", c);
    // Roll, then close only the roll's Modifier Window.
    const rolled = act(e, dice(inParty(state, "p1", "hero_caller#0"), 4, 3), { type: "ROLL_HERO_EFFECT", player: "p1", hero: "hero_caller#0" });
    const asked = passWindow(e, rolled.state).state;
    // The only hero in hand is played without a Decision, and its Challenge Window opens.
    expect(asked.pendingDecision).toBeNull();
    expect(awaiting(e, asked)).toEqual(["p2", "p3"]);
    const challenged = act(e, dice(asked, 6, 6, 1, 1), { type: "PLAY_CHALLENGE", player: "p2", card: "challenge#0" }).state;
    const r = passAll(e, challenged);
    expect(r.events).toContainEqual(expect.objectContaining({ type: "CHALLENGE_RESOLVED", succeeded: true }));
    expect(r.state.discardPile).toContain("hero_bard#0");
    expect(party(r.state, "p1").map((h) => h.instanceId)).not.toContain("hero_bard#0");
  });

  it("plays an item onto a hero picked as a second Decision", () => {
    const e = engineWith({ caller: { ...PLAY_HERO, filter: { types: ["item"] } } });
    const state = give(give(inParty(start(e), "p1", "hero_bard#0"), "p1", "item_plain#0"), "p3", "item_plain#1");
    const asked = rollHero(e, state, "caller").state;
    // The only item in hand needs no pick; where it goes does.
    expect(decision(asked)).toMatchObject({ player: "p1", kind: "chooseHero", options: [{ id: "hero_bard#0" }, { id: "hero_caller#0" }] });
    const r = passAll(e, answer(e, asked, "hero_bard#0").state);
    expect(party(r.state, "p1").find((h) => h.instanceId === "hero_bard#0")!.equippedItem).toBe("item_plain#0");
  });

  it("spends the play's AP when it isn't free, and offers only what the player can pay for", () => {
    const e = engineWith({ caller: { ...PLAY_HERO, free: false } });
    const state = give(start(e), "p1", "hero_bard#0");
    for (const c of hand(state, "p1").filter((c) => c.startsWith("hero_") && c !== "hero_bard#0")) give(state, "p3", c);
    const r = passAll(e, rollHero(e, state, "caller").state);
    expect(party(r.state, "p1").map((h) => h.instanceId)).toContain("hero_bard#0");
    expect(r.state.actionPoints).toBe(1);

    const broke = give(start(e), "p1", "hero_bard#0");
    broke.actionPoints = 1;
    const none = rollHero(e, broke, "caller").state;
    expect(hand(none, "p1")).toContain("hero_bard#0");
    expect(none.stack).toEqual([]);
  });

  it("offers only players who have a card to play", () => {
    const e = engineWith({ caller: { ...PLAY_HERO, who: { choose: "other" } } });
    const state = start(e);
    for (const c of hand(state, "p3").filter((c) => c.startsWith("hero_"))) give(state, "p1", c);
    give(state, "p2", "hero_bard#0");
    const r = rollHero(e, state, "caller");
    // p3 has no hero, so p2 is the only player to pick, with no Decision: p2 goes straight to picking a hero.
    expect(decision(r.state)).toMatchObject({ player: "p2", kind: "chooseCardFromHand" });
  });

  it("does nothing when no card in the hand fits", () => {
    const e = engineWith({ caller: PLAY_HERO });
    const state = start(e);
    for (const c of hand(state, "p1").filter((c) => c.startsWith("hero_"))) give(state, "p3", c);
    const r = rollHero(e, state, "caller").state;
    expect(r.pendingDecision).toBeNull();
    expect(r.stack).toEqual([]);
  });
});
