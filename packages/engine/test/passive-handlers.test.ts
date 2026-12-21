import { CardLoadError, loadCardDefs, type CardDef } from "@here-to-slay/cards";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PASSIVE_HANDLERS, PENDING_PASSIVE_HANDLERS, type PassiveHandler } from "../src/handlers.js";
import { ACCEPT, DECLINE, createRoomEngine, type GameState } from "../src/index.js";
import { stealHero } from "../src/party.js";
import { players, smallSet } from "./cards.js";
import { act, answer, awaiting, decision, defsWith, dice, equip, give, hand, inParty, party, passAll, rollHero, TEST_RULES } from "./scenario.js";

/** What each fixture handler run saw: who controls it, the card granting it, and its hook's context. */
const runs: { controller: string; source: string; hook: unknown }[] = [];

/** Fixture handlers, added to the engine's own for these tests: no real card data. */
const FIXTURES: Record<string, PassiveHandler> = {
  fixtureRecord: (_defs, state, frame) => {
    state.stack.pop();
    runs.push({ controller: frame.controller, source: state.cards[frame.source]!, hook: frame.hook });
  },
  /** Steals the hero about to be destroyed into the controller's party, if it isn't theirs already. */
  fixtureRescue: (defs, state, frame, events) => {
    state.stack.pop();
    const { target, owner } = frame.hook!;
    if (owner !== frame.controller) stealHero(defs, state, frame.controller, owner!, target!, events);
  },
};

beforeAll(() => {
  Object.assign(PASSIVE_HANDLERS, FIXTURES);
});
afterAll(() => {
  for (const name of Object.keys(FIXTURES)) delete (PASSIVE_HANDLERS as Record<string, PassiveHandler>)[name];
});

/** An engine for `defs` with every Party Leader's passive replaced by `passive`. */
function leadersWith(passive: object, defs: readonly CardDef[] = smallSet()) {
  return createRoomEngine(loadCardDefs(defs.map((d) => (d.type === "leader" ? { ...d, passive } : d))));
}

function begin(e: ReturnType<typeof createRoomEngine>): GameState {
  runs.length = 0;
  return e.createGame({ players: players(2), seed: "handlers", config: { firstPlayerMethod: "firstSeat", leaderSelection: "random", ...TEST_RULES } });
}

describe("a passive with a handler", () => {
  it("runs its handler at its hook, controlled by the passive's owner", () => {
    const e = leadersWith({ hook: "onTurnStart", handler: "fixtureRecord" });
    const state = begin(e);
    // p1's first turn started at setup.
    expect(runs).toEqual([{ controller: "p1", source: state.cards[state.players[0]!.leader!], hook: {} }]);
  });
});

describe("loading a passive's handler", () => {
  it("fails loudly for a handler the engine doesn't know, naming the card and the field", () => {
    const defs = loadCardDefs(
      smallSet().map((d) =>
        d.type === "leader" ? { ...d, passive: { hook: "onTurnStart", handler: "noSuchHandler" } }
        : d.id === "monster_1" ? { ...d, reward: { hook: "afterRoll", handler: "toString" } }
        : d,
      ),
    );
    expect(() => createRoomEngine(defs)).toThrow(CardLoadError);
    expect(() => createRoomEngine(defs)).toThrow(/card "leader_bard": field "passive.handler": unknown passive handler "noSuchHandler"/);
    expect(() => createRoomEngine(defs)).toThrow(/card "monster_1": field "reward.handler": unknown passive handler "toString"/);
  });

  const [pending] = Object.keys(PENDING_PASSIVE_HANDLERS);
  it.skipIf(pending === undefined)("loads a handler still waiting on its issue, and throws if it ever runs", () => {
    const e = leadersWith({ hook: "onTurnStart", handler: pending });
    expect(() => begin(e)).toThrow(/isn't built yet/);
  });
});

describe("hook points for handlers", () => {
  it("onCardDrawn fires for the drawer once per card, in the order drawn", () => {
    const e = leadersWith({ hook: "onCardDrawn", handler: "fixtureRecord" });
    let state = begin(e);
    const first = state.mainDeck[0];
    state = act(e, state, { type: "DRAW_CARD", player: "p1" }).state;
    expect(runs.map((r) => [r.controller, r.hook])).toEqual([["p1", { card: first }]]);

    runs.length = 0;
    state.actionPoints = 3;
    const next = state.mainDeck.slice(0, 5);
    state = act(e, state, { type: "DISCARD_AND_REDRAW", player: "p1" }).state;
    expect(runs.map((r) => r.hook)).toEqual(next.map((card) => ({ card })));
    expect(state.stack).toEqual([]);
  });

  it("onCardDrawn fires for a draw by a card's effect too", () => {
    const e = leadersWith({ hook: "onCardDrawn", handler: "fixtureRecord" }, defsWith({ drawer: { op: "draw", who: "self", amount: 2 } }));
    const state = inParty(begin(e), "p1", "hero_drawer#0");
    const next = state.mainDeck.slice(0, 2);
    rollHero(e, state, "drawer");
    expect(runs.map((r) => [r.controller, r.hook])).toEqual(next.map((card) => ["p1", { card }]));
  });

  it("onModifierPlayed fires for every player, from whoever played it, and the window stays open", () => {
    const e = leadersWith({ hook: "onModifierPlayed", handler: "fixtureRecord" });
    let state = give(dice(inParty(begin(e), "p1", "hero_bard#0"), 4, 3), "p2", "mod#0");
    const rolled = act(e, state, { type: "ROLL_HERO_EFFECT", player: "p1", hero: "hero_bard#0" });
    const roll = rolled.events.flatMap((ev) => (ev.type === "DICE_ROLLED" ? [ev.roll] : []))[0]!;
    state = act(e, rolled.state, { type: "PLAY_MODIFIER", player: "p2", card: "mod#0", value: 2, roll }).state;
    const hook = { card: "mod#0", by: "p2", roll, roller: "p1" };
    expect(runs.map((r) => [r.controller, r.hook])).toEqual([["p2", hook], ["p1", hook]]);
    expect(awaiting(e, state)).toEqual(["p1", "p2"]);
  });

  it("onModifierPlayed with an optional draw (no handler) lets each owner draw when anyone plays a Modifier", () => {
    const e = leadersWith({ hook: "onModifierPlayed", effect: { op: "optional", chooser: "self", effect: { op: "draw", who: "self", amount: 1 } } });
    let state = give(dice(inParty(begin(e), "p1", "hero_bard#0"), 4, 3), "p2", "mod#0");
    const rolled = act(e, state, { type: "ROLL_HERO_EFFECT", player: "p1", hero: "hero_bard#0" });
    const roll = rolled.events.flatMap((ev) => (ev.type === "DICE_ROLLED" ? [ev.roll] : []))[0]!;
    state = act(e, rolled.state, { type: "PLAY_MODIFIER", player: "p2", card: "mod#0", value: 2, roll }).state;
    const before = { p1: hand(state, "p1").length, p2: hand(state, "p2").length };
    // Whoever played it is asked first, then the others in turn order: p2 draws, p1 declines.
    expect(decision(state)).toMatchObject({ player: "p2", kind: "confirmOptional" });
    state = answer(e, state, ACCEPT).state;
    expect(decision(state)).toMatchObject({ player: "p1", kind: "confirmOptional" });
    state = answer(e, state, DECLINE).state;
    expect({ p1: hand(state, "p1").length, p2: hand(state, "p2").length }).toEqual({ p1: before.p1, p2: before.p2 + 1 });
    expect(awaiting(e, state)).toEqual(["p1", "p2"]);
  });

  describe("beforeHeroDestroyed", () => {
    const DESTROY = { op: "destroy", target: { owner: "other", chosenBy: "self" } } as const;

    it("fires for the destroyer, then the owner, before the hero leaves", () => {
      const e = leadersWith({ hook: "beforeHeroDestroyed", handler: "fixtureRecord" }, defsWith({ destroyer: DESTROY }));
      const state = rollHero(e, inParty(begin(e), "p2", "hero_bard#0"), "destroyer").state;
      const hook = { target: "hero_bard#0", owner: "p2", by: "p1" };
      expect(runs.map((r) => [r.controller, r.hook])).toEqual([["p1", hook], ["p2", hook]]);
      expect(state.discardPile).toContain("hero_bard#0");
    });

    it("destroys nothing when a handler has taken the hero out of its owner's party", () => {
      const e = leadersWith({ hook: "beforeHeroDestroyed", handler: "fixtureRescue" }, defsWith({ destroyer: DESTROY }));
      const r = rollHero(e, inParty(begin(e), "p2", "hero_bard#0"), "destroyer");
      expect(party(r.state, "p1").map((h) => h.instanceId)).toContain("hero_bard#0");
      expect(r.events.some((ev) => ev.type === "HERO_DESTROYED")).toBe(false);
    });
  });

  describe("tell a handler more at the existing hooks", () => {
    it("afterRoll says whether a hero roll succeeded", () => {
      const e = leadersWith({ hook: "afterRoll", handler: "fixtureRecord" }, defsWith({ plain: { op: "draw", who: "self", amount: 1 } }));
      rollHero(e, begin(e), "plain");
      expect(runs.map((r) => r.hook)).toEqual([{ rollKind: "heroEffect", heroClass: "wizard", hero: "hero_plain#0", succeeded: true }]);
    });

    it("onChallenged says who challenged", () => {
      const e = leadersWith({ hook: "onChallenged", handler: "fixtureRecord" });
      let state = give(give(begin(e), "p1", "hero_bard#0"), "p2", "challenge#0");
      state = act(e, state, { type: "PLAY_HERO", player: "p1", card: "hero_bard#0" }).state;
      act(e, state, { type: "PLAY_CHALLENGE", player: "p2", card: "challenge#0" });
      expect(runs.map((r) => [r.controller, r.hook])).toEqual([["p1", { action: "PLAY_HERO", by: "p2" }]]);
    });

    it("onHeroLeaveParty says which hero left whose party, and how", () => {
      const e = leadersWith(
        { hook: "onHeroLeaveParty", handler: "fixtureRecord" },
        defsWith({
          destroyer: { op: "destroy", target: { owner: "other", chosenBy: "self" } },
          sacrificer: { op: "sacrifice", who: { choose: "other" }, amount: 1 },
          robber: { op: "steal", from: { choose: "other" }, target: { owner: "other", chosenBy: "self" } },
        }),
      );
      rollHero(e, inParty(begin(e), "p2", "hero_bard#0"), "destroyer");
      expect(runs.map((r) => [r.controller, r.hook])).toEqual([["p2", { heroClass: "bard", target: "hero_bard#0", owner: "p2", how: "destroyed" }]]);
      runs.length = 0;
      rollHero(e, inParty(begin(e), "p2", "hero_bard#0"), "sacrificer");
      expect(runs.map((r) => [r.controller, r.hook])).toEqual([["p2", { heroClass: "bard", target: "hero_bard#0", owner: "p2", how: "sacrificed" }]]);
      runs.length = 0;
      rollHero(e, inParty(begin(e), "p2", "hero_bard#0"), "robber");
      expect(runs.map((r) => [r.controller, r.hook])).toEqual([["p2", { heroClass: "bard", target: "hero_bard#0", owner: "p2", how: "stolen" }]]);
    });
  });
});

describe("modifierPlusMinusOne", () => {
  /** p1 rolls 7 for a hero, then `by` plays a +2 Modifier on it, with every Party Leader granting the passive. */
  function modifierOnRoll(by: "p1" | "p2") {
    const e = leadersWith({ hook: "onModifierPlayed", handler: "modifierPlusMinusOne" });
    let state = give(dice(inParty(begin(e), "p1", "hero_bard#0"), 4, 3), by, "mod#0");
    const rolled = act(e, state, { type: "ROLL_HERO_EFFECT", player: "p1", hero: "hero_bard#0" });
    const roll = rolled.events.flatMap((ev) => (ev.type === "DICE_ROLLED" ? [ev.roll] : []))[0]!;
    state = act(e, rolled.state, { type: "PLAY_MODIFIER", player: by, card: "mod#0", value: 2, roll }).state;
    return { e, state };
  }

  /** The total of the one roll in the open Modifier Window. */
  function total(state: GameState): number {
    const window = state.stack.find((f) => f.kind === "modifierWindow");
    if (window?.kind !== "modifierWindow") throw new Error("No Modifier Window is open");
    return window.rolls[0]!.total;
  }

  it("asks whoever played the Modifier, and only them, for +1 or -1 on that roll", () => {
    const { e, state } = modifierOnRoll("p2");
    expect(decision(state)).toMatchObject({ player: "p2", kind: "chooseOption", options: [{ id: "1", label: "+1" }, { id: "-1", label: "-1" }] });
    const r = answer(e, state, "-1");
    expect(total(r.state)).toBe(7 + 2 - 1);
    expect(r.events).toContainEqual(expect.objectContaining({ type: "ROLL_ADJUSTED", player: "p2", value: -1, total: 8 }));
    // p1's own passive didn't fire for p2's Modifier, and the window is open again to everyone.
    expect(r.state.pendingDecision).toBeNull();
    expect(awaiting(e, r.state)).toEqual(["p1", "p2"]);
  });

  it("works on the controller's own roll too", () => {
    const { e, state } = modifierOnRoll("p1");
    expect(decision(state)).toMatchObject({ player: "p1", kind: "chooseOption" });
    expect(total(answer(e, state, "1").state)).toBe(7 + 2 + 1);
  });
});

describe("bonusWhenOthersModifyYourRoll", () => {
  /** p1 rolls 7 for a hero, then `by` plays a +2 Modifier on it, with both Party Leaders granting the passive. */
  function modifierOnRoll(by: "p1" | "p2") {
    const e = leadersWith({ hook: "onModifierPlayed", handler: "bonusWhenOthersModifyYourRoll" });
    const state = give(dice(inParty(begin(e), "p1", "hero_bard#0"), 4, 3), by, "mod#0");
    const rolled = act(e, state, { type: "ROLL_HERO_EFFECT", player: "p1", hero: "hero_bard#0" });
    const roll = rolled.events.flatMap((ev) => (ev.type === "DICE_ROLLED" ? [ev.roll] : []))[0]!;
    return { e, ...act(e, rolled.state, { type: "PLAY_MODIFIER", player: by, card: "mod#0", value: 2, roll }) };
  }

  /** The total of the one roll in the open Modifier Window. */
  function total(state: GameState): number {
    const window = state.stack.find((f) => f.kind === "modifierWindow");
    if (window?.kind !== "modifierWindow") throw new Error("No Modifier Window is open");
    return window.rolls[0]!.total;
  }

  it("adds +1 to the controller's roll when another player plays a Modifier on it, with no Decision", () => {
    const { e, state, events } = modifierOnRoll("p2");
    expect(state.pendingDecision).toBeNull();
    // Only p1's passive fires: the roll isn't p2's.
    expect(total(state)).toBe(7 + 2 + 1);
    expect(events.filter((ev) => ev.type === "ROLL_ADJUSTED")).toEqual([expect.objectContaining({ player: "p1", value: 1, total: 10 })]);
    expect(awaiting(e, state)).toEqual(["p1", "p2"]);
  });

  it("does nothing when the controller plays a Modifier on their own roll, or another player's", () => {
    const { state, events } = modifierOnRoll("p1");
    expect(state.pendingDecision).toBeNull();
    expect(total(state)).toBe(7 + 2);
    expect(events.some((ev) => ev.type === "ROLL_ADJUSTED")).toBe(false);
  });
});

describe("discardOnHeroSuccess", () => {
  /** A cursed item that makes its hero's owner discard after each successful roll for that hero's effect. */
  const DISCARDING_ITEM = {
    id: "item_discarding",
    type: "cursedItem",
    name: "Discarding item",
    text: "",
    copies: 1,
    passive: { hook: "afterRoll", handler: "discardOnHeroSuccess" },
  };
  const NOTHING = { op: "custom", handler: "doNothing" } as const;

  /** p1, holding both Modifiers, rolls `a` + `b` for `hero` (each needs 7); only `hero_worn` wears the item. Everyone passes. */
  function rollWithItem(a: number, b: number, hero = "hero_worn#0") {
    const e = createRoomEngine(defsWith({ worn: NOTHING, bare: NOTHING }, 0, [DISCARDING_ITEM]));
    let state = begin(e);
    state.players[0]!.hand = [];
    state = give(inParty(state, "p1", "hero_worn#0", "hero_bare#0"), "p1", "mod#0", "mod#1");
    equip(state, "hero_worn#0", "item_discarding#0");
    const r = passAll(e, act(e, dice(state, a, b), { type: "ROLL_HERO_EFFECT", player: "p1", hero }).state);
    return { e, state: r.state };
  }

  it("has the hero's owner discard a card of their choice when the roll succeeds", () => {
    const { e, state } = rollWithItem(4, 3);
    expect(decision(state)).toMatchObject({ player: "p1", kind: "chooseCardFromHand", discard: true });
    const r = answer(e, state, "mod#1");
    expect(hand(r.state, "p1")).toEqual(["mod#0"]);
    expect(r.state.discardPile).toContain("mod#1");
    expect(r.state.pendingDecision).toBeNull();
  });

  it("does nothing when the roll fails", () => {
    const { state } = rollWithItem(1, 2);
    expect(state.pendingDecision).toBeNull();
    expect(hand(state, "p1")).toEqual(["mod#0", "mod#1"]);
  });

  it("does nothing when another hero's roll succeeds", () => {
    const { state } = rollWithItem(4, 3, "hero_bare#0");
    expect(state.pendingDecision).toBeNull();
    expect(hand(state, "p1")).toEqual(["mod#0", "mod#1"]);
  });
});

describe("mayDrawOnHeroSuccess", () => {
  /** A monster whose reward lets its slayer draw after each successful roll for a hero's effect. */
  const DRAWING_MONSTER = {
    id: "monster_drawing",
    type: "monster",
    name: "Drawing monster",
    text: "",
    copies: 1,
    requirement: { kind: "none" },
    slayAt: 8,
    defeatAt: 4,
    penalty: { op: "discard", who: "self", amount: 1, chosenBy: "self" },
    reward: { hook: "afterRoll", handler: "mayDrawOnHeroSuccess" },
  };
  const NOTHING = { op: "custom", handler: "doNothing" } as const;

  /** p1, who slew the monster, rolls `a` + `b` for a hero needing 7. Everyone passes. */
  function rollWithMonster(a: number, b: number) {
    const e = createRoomEngine(defsWith({ plain: NOTHING }, 0, [DRAWING_MONSTER]));
    let state = begin(e);
    state.monsterDeck = state.monsterDeck.filter((m) => m !== "monster_drawing#0");
    state.activeMonsters = state.activeMonsters.filter((m) => m !== "monster_drawing#0");
    state.players[0]!.slainMonsters.push("monster_drawing#0");
    state = inParty(state, "p1", "hero_plain#0");
    const before = hand(state, "p1").length;
    const r = passAll(e, act(e, dice(state, a, b), { type: "ROLL_HERO_EFFECT", player: "p1", hero: "hero_plain#0" }).state);
    return { e, state: r.state, before };
  }

  it("lets the roller draw a card when the roll succeeds", () => {
    const { e, state, before } = rollWithMonster(4, 3);
    expect(decision(state)).toMatchObject({ player: "p1", kind: "confirmOptional" });
    const r = answer(e, state, ACCEPT);
    expect(hand(r.state, "p1").length).toBe(before + 1);
    expect(r.state.pendingDecision).toBeNull();
  });

  it("draws nothing when the roller declines", () => {
    const { e, state, before } = rollWithMonster(4, 3);
    const r = answer(e, state, DECLINE);
    expect(hand(r.state, "p1").length).toBe(before);
    expect(r.state.pendingDecision).toBeNull();
  });

  it("does nothing when the roll fails", () => {
    const { state, before } = rollWithMonster(1, 2);
    expect(state.pendingDecision).toBeNull();
    expect(hand(state, "p1").length).toBe(before);
  });
});

describe("challengerDiscards", () => {
  /** A monster whose reward makes each player who challenges its slayer discard a card. */
  const PUNISHING_MONSTER = {
    id: "monster_punishing",
    type: "monster",
    name: "Punishing monster",
    text: "",
    copies: 1,
    requirement: { kind: "none" },
    slayAt: 8,
    defeatAt: 4,
    penalty: { op: "discard", who: "self", amount: 1, chosenBy: "self" },
    reward: { hook: "onChallenged", handler: "challengerDiscards" },
  };

  /** `slayer` has slain the monster; p1 plays a hero, and p2 challenges it, holding `extra` too. Hands start empty. */
  function challenge(slayer: "p1" | "p2", extra: string[]) {
    const e = createRoomEngine(defsWith({}, 0, [PUNISHING_MONSTER]));
    let state = begin(e);
    state.monsterDeck = state.monsterDeck.filter((m) => m !== "monster_punishing#0");
    state.activeMonsters = state.activeMonsters.filter((m) => m !== "monster_punishing#0");
    state.players.find((p) => p.id === slayer)!.slainMonsters.push("monster_punishing#0");
    for (const p of state.players) p.hand = [];
    state = give(give(state, "p1", "hero_bard#0"), "p2", "challenge#0", ...extra);
    state = act(e, state, { type: "PLAY_HERO", player: "p1", card: "hero_bard#0" }).state;
    return { e, state: act(e, state, { type: "PLAY_CHALLENGE", player: "p2", card: "challenge#0" }).state };
  }

  it("has the player who challenges the slayer discard a card of their choice", () => {
    const { e, state } = challenge("p1", ["mod#0", "mod#1"]);
    expect(decision(state)).toMatchObject({ player: "p2", kind: "chooseCardFromHand", discard: true });
    const r = answer(e, state, "mod#1");
    expect(hand(r.state, "p2")).toEqual(["mod#0"]);
    expect(r.state.discardPile).toContain("mod#1");
    expect(r.state.stack.some((f) => f.kind === "challengeDuel")).toBe(true);
  });

  it("asks nothing when the challenger's hand is empty, and the duel goes on", () => {
    const { state } = challenge("p1", []);
    expect(state.pendingDecision?.kind).not.toBe("chooseCardFromHand");
    expect(state.stack.some((f) => f.kind === "challengeDuel")).toBe(true);
  });

  it("does nothing when the slayer is the one challenging", () => {
    const { state } = challenge("p2", ["mod#0"]);
    expect(state.pendingDecision?.kind).not.toBe("chooseCardFromHand");
    expect(hand(state, "p2")).toEqual(["mod#0"]);
  });
});

describe("stealInsteadOfDestroy", () => {
  /** A monster whose reward lets its slayer steal each hero they would destroy instead. */
  const GREEDY_MONSTER = {
    id: "monster_greedy",
    type: "monster",
    name: "Greedy monster",
    text: "",
    copies: 1,
    requirement: { kind: "none" },
    slayAt: 8,
    defeatAt: 4,
    penalty: { op: "discard", who: "self", amount: 1, chosenBy: "self" },
    reward: { hook: "beforeHeroDestroyed", handler: "stealInsteadOfDestroy" },
  };
  const DESTROY = { op: "destroy", target: { owner: "other", chosenBy: "self" } } as const;

  /** `slayer` has slain the monster; p1 rolls a hero that destroys p2's hero. */
  function destroyWith(slayer: "p1" | "p2", setup: (state: GameState) => GameState = (s) => s) {
    const e = createRoomEngine(defsWith({ destroyer: DESTROY }, 0, [GREEDY_MONSTER]));
    let state = begin(e);
    state.monsterDeck = state.monsterDeck.filter((m) => m !== "monster_greedy#0");
    state.activeMonsters = state.activeMonsters.filter((m) => m !== "monster_greedy#0");
    state.players.find((p) => p.id === slayer)!.slainMonsters.push("monster_greedy#0");
    state = setup(inParty(state, "p2", "hero_bard#0"));
    return { e, r: rollHero(e, state, "destroyer") };
  }

  it("asks the destroyer whether to steal the hero instead, and steals it on Accept", () => {
    const { e, r } = destroyWith("p1");
    expect(decision(r.state)).toMatchObject({ player: "p1", kind: "confirmOptional" });
    const after = answer(e, r.state, ACCEPT);
    expect(party(after.state, "p1").map((h) => h.instanceId)).toContain("hero_bard#0");
    expect(party(after.state, "p2")).toEqual([]);
    expect(after.state.discardPile).not.toContain("hero_bard#0");
    expect(after.events.some((ev) => ev.type === "HERO_STOLEN")).toBe(true);
    expect(after.events.some((ev) => ev.type === "HERO_DESTROYED")).toBe(false);
    expect(after.state.stack).toEqual([]);
  });

  it("destroys the hero as usual on Decline", () => {
    const { e, r } = destroyWith("p1");
    const after = answer(e, r.state, DECLINE);
    expect(after.state.discardPile).toContain("hero_bard#0");
    expect(after.events.some((ev) => ev.type === "HERO_DESTROYED")).toBe(true);
    expect(after.state.pendingDecision).toBeNull();
  });

  it("does nothing when someone else destroys the slayer's hero", () => {
    const { r } = destroyWith("p2");
    expect(r.state.pendingDecision).toBeNull();
    expect(r.state.discardPile).toContain("hero_bard#0");
  });

  it("asks nothing, and destroys the hero, when its party is protected from steals", () => {
    const { r } = destroyWith("p1", (s) => {
      s.players.find((p) => p.id === "p2")!.protectedFrom.push("steal");
      return s;
    });
    expect(r.state.pendingDecision).toBeNull();
    expect(r.state.discardPile).toContain("hero_bard#0");
  });
});

describe("mayDrawWhenHeroDestroyed", () => {
  /** A monster whose reward lets its slayer draw each time one of their heroes is destroyed. */
  const CONSOLING_MONSTER = {
    id: "monster_consoling",
    type: "monster",
    name: "Consoling monster",
    text: "",
    copies: 1,
    requirement: { kind: "none" },
    slayAt: 8,
    defeatAt: 4,
    penalty: { op: "discard", who: "self", amount: 1, chosenBy: "self" },
    reward: { hook: "onHeroLeaveParty", handler: "mayDrawWhenHeroDestroyed" },
  };
  const HERO_LOSSES = {
    destroyer: { op: "destroy", target: { owner: "other", chosenBy: "self" } },
    sacrificer: { op: "sacrifice", who: { choose: "other" }, amount: 1 },
    robber: { op: "steal", from: { choose: "other" }, target: { owner: "other", chosenBy: "self" } },
  } as const;

  /** `slayer` has slain the monster; p1 rolls `hero`, which acts on p2's hero. */
  function loseHero(slayer: "p1" | "p2", hero: keyof typeof HERO_LOSSES) {
    const e = createRoomEngine(defsWith(HERO_LOSSES, 0, [CONSOLING_MONSTER]));
    let state = begin(e);
    state.monsterDeck = state.monsterDeck.filter((m) => m !== "monster_consoling#0");
    state.activeMonsters = state.activeMonsters.filter((m) => m !== "monster_consoling#0");
    state.players.find((p) => p.id === slayer)!.slainMonsters.push("monster_consoling#0");
    state = inParty(state, "p2", "hero_bard#0");
    const before = hand(state, "p2").length;
    return { e, r: rollHero(e, state, hero), before };
  }

  it("lets the slayer draw a card when one of their heroes is destroyed", () => {
    const { e, r, before } = loseHero("p2", "destroyer");
    expect(r.state.discardPile).toContain("hero_bard#0");
    expect(decision(r.state)).toMatchObject({ player: "p2", kind: "confirmOptional" });
    const after = answer(e, r.state, ACCEPT);
    expect(hand(after.state, "p2").length).toBe(before + 1);
    expect(after.state.pendingDecision).toBeNull();
  });

  it("draws nothing when the slayer declines", () => {
    const { e, r, before } = loseHero("p2", "destroyer");
    const after = answer(e, r.state, DECLINE);
    expect(hand(after.state, "p2").length).toBe(before);
    expect(after.state.pendingDecision).toBeNull();
  });

  it("does nothing when the slayer's hero is sacrificed or stolen instead", () => {
    for (const hero of ["sacrificer", "robber"] as const) {
      const { r, before } = loseHero("p2", hero);
      expect(r.state.pendingDecision?.kind).not.toBe("confirmOptional");
      expect(hand(r.state, "p2").length).toBe(before);
    }
  });

  it("does nothing when the slayer destroys someone else's hero", () => {
    const { r } = loseHero("p1", "destroyer");
    expect(r.state.pendingDecision).toBeNull();
  });
});

describe("mayPlayDrawnItem", () => {
  /** A Cursed item, which goes on any player's hero. */
  const CURSED = { id: "item_cursed", type: "cursedItem", name: "Cursed item", text: "", copies: 1 };

  /** Every leader lets its owner play an Item card they draw; p1 has `heroes`, p2 has `theirs`, and p1 draws `card`. */
  function drawn(card: string, heroes = ["hero_bard#0"], theirs: string[] = []) {
    const e = leadersWith({ hook: "onCardDrawn", handler: "mayPlayDrawnItem" }, defsWith({}, 0, [CURSED]));
    let state = begin(e);
    for (const hero of heroes) state = inParty(state, "p1", hero);
    for (const hero of theirs) state = inParty(state, "p2", hero);
    state.mainDeck = [card, ...state.mainDeck.filter((c) => c !== card)];
    const r = act(e, state, { type: "DRAW_CARD", player: "p1" });
    return { e, r, ap: r.state.actionPoints };
  }

  it("lets the drawer play a drawn item at once, for free, Challenge Window and all", () => {
    const { e, r, ap } = drawn("item_plain#0");
    expect(decision(r.state)).toMatchObject({ player: "p1", kind: "confirmOptional" });
    const accepted = answer(e, r.state, ACCEPT);
    expect(awaiting(e, accepted.state)).toEqual(["p2"]);
    const after = passAll(e, accepted.state);
    expect(party(after.state, "p1")[0]).toMatchObject({ instanceId: "hero_bard#0", equippedItem: "item_plain#0" });
    expect(hand(after.state, "p1")).not.toContain("item_plain#0");
    expect(after.state.actionPoints).toBe(ap);
  });

  it("keeps the item in hand when the drawer declines", () => {
    const { e, r } = drawn("item_plain#0");
    const after = answer(e, r.state, DECLINE);
    expect(hand(after.state, "p1")).toContain("item_plain#0");
    expect(after.state.pendingDecision).toBeNull();
    expect(after.state.stack).toEqual([]);
  });

  it("asks which hero when the item fits several", () => {
    const { e, r } = drawn("item_plain#0", ["hero_bard#0", "hero_fighter#0"]);
    const hero = answer(e, r.state, ACCEPT);
    expect(decision(hero.state)).toMatchObject({ player: "p1", kind: "chooseHero" });
    const after = passAll(e, answer(e, hero.state, "hero_fighter#0").state);
    expect(party(after.state, "p1").find((h) => h.instanceId === "hero_fighter#0")!.equippedItem).toBe("item_plain#0");
  });

  it("lets a drawn Cursed item go on another player's hero", () => {
    const { e, r } = drawn("item_cursed#0", [], ["hero_bard#0"]);
    const after = passAll(e, answer(e, r.state, ACCEPT).state);
    expect(party(after.state, "p2")[0]!.equippedItem).toBe("item_cursed#0");
  });

  it("does nothing for a drawn card that isn't an item, or an item with no hero to go on", () => {
    expect(drawn("mod#0").r.state.pendingDecision).toBeNull();
    const noHero = drawn("item_plain#0", []);
    expect(noHero.r.state.pendingDecision).toBeNull();
    expect(hand(noHero.r.state, "p1")).toContain("item_plain#0");
  });
});

describe("mayPlayDrawnMagic", () => {
  /** A Magic card that draws two cards. */
  const MAGIC = { id: "magic_draw", type: "magic", name: "Drawing magic", text: "", copies: 1, effect: { op: "draw", who: "self", amount: 2 } };

  /** Every leader lets its owner play a Magic card they draw; p1 draws `card`. */
  function drawn(card: string) {
    const e = leadersWith({ hook: "onCardDrawn", handler: "mayPlayDrawnMagic" }, defsWith({}, 0, [MAGIC]));
    const state = begin(e);
    state.mainDeck = [card, ...state.mainDeck.filter((c) => c !== card)];
    const r = act(e, state, { type: "DRAW_CARD", player: "p1" });
    return { e, r, ap: r.state.actionPoints, size: hand(r.state, "p1").length };
  }

  it("lets the drawer play a drawn Magic card at once, for free, Challenge Window and all", () => {
    const { e, r, ap, size } = drawn("magic_draw#0");
    expect(decision(r.state)).toMatchObject({ player: "p1", kind: "confirmOptional" });
    const accepted = answer(e, r.state, ACCEPT);
    expect(awaiting(e, accepted.state)).toEqual(["p2"]);
    const after = passAll(e, accepted.state);
    expect(hand(after.state, "p1")).not.toContain("magic_draw#0");
    expect(after.state.discardPile).toContain("magic_draw#0");
    // The Magic card left the hand, and its effect drew two.
    expect(hand(after.state, "p1")).toHaveLength(size + 1);
    expect(after.state.actionPoints).toBe(ap);
  });

  it("keeps the Magic card in hand when the drawer declines", () => {
    const { e, r } = drawn("magic_draw#0");
    const after = answer(e, r.state, DECLINE);
    expect(hand(after.state, "p1")).toContain("magic_draw#0");
    expect(after.state.pendingDecision).toBeNull();
    expect(after.state.stack).toEqual([]);
  });

  it("does nothing for a drawn card that isn't a Magic card", () => {
    expect(drawn("item_plain#0").r.state.pendingDecision).toBeNull();
    expect(drawn("mod#0").r.state.pendingDecision).toBeNull();
  });
});

describe("revealDrawnModifierToDraw", () => {
  /** Every leader lets its owner reveal a Modifier they draw to draw another; p1 draws `first`, then `second`. */
  function drawn(first: string, second = "item_plain#0") {
    const e = leadersWith({ hook: "onCardDrawn", handler: "revealDrawnModifierToDraw" }, defsWith());
    const state = begin(e);
    state.mainDeck = [first, second, ...state.mainDeck.filter((c) => c !== first && c !== second)];
    const r = act(e, state, { type: "DRAW_CARD", player: "p1" });
    return { e, r, ap: r.state.actionPoints, size: hand(r.state, "p1").length };
  }

  it("lets the drawer reveal a drawn Modifier card to draw a second card", () => {
    const { e, r, ap, size } = drawn("mod#0");
    expect(decision(r.state)).toMatchObject({ player: "p1", kind: "confirmOptional" });
    const after = answer(e, r.state, ACCEPT);
    expect(after.events).toContainEqual(expect.objectContaining({ type: "CARD_REVEALED", player: "p1", card: { id: "mod#0", def: "mod" } }));
    expect(hand(after.state, "p1")).toEqual(expect.arrayContaining(["mod#0", "item_plain#0"]));
    expect(hand(after.state, "p1")).toHaveLength(size + 1);
    expect(after.state.actionPoints).toBe(ap);
    expect(after.state.pendingDecision).toBeNull();
    expect(after.state.stack).toEqual([]);
  });

  it("asks again when the second card is a Modifier too", () => {
    const { e, r } = drawn("mod#0", "mod#1");
    const again = answer(e, r.state, ACCEPT);
    expect(decision(again.state)).toMatchObject({ player: "p1", kind: "confirmOptional" });
    expect(hand(answer(e, again.state, DECLINE).state, "p1")).toContain("mod#1");
  });

  it("draws nothing more when the drawer declines", () => {
    const { e, r, size } = drawn("mod#0");
    const after = answer(e, r.state, DECLINE);
    expect(after.events.some((ev) => ev.type === "CARD_REVEALED")).toBe(false);
    expect(hand(after.state, "p1")).toHaveLength(size);
    expect(after.state.stack).toEqual([]);
  });

  it("does nothing for a drawn card that isn't a Modifier", () => {
    expect(drawn("item_plain#0", "mod#0").r.state.pendingDecision).toBeNull();
  });
});
