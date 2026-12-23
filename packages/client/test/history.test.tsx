import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import type { GameEvent } from "@here-to-slay/engine";
import { afterEach, describe, expect, it } from "vitest";
import { latestDice } from "../src/board/dice.js";
import { history } from "../src/board/history.js";
import { ALICE_HERO, BOT_HERO, CHALLENGE, newGame, step, viewOf } from "./real-game.js";
import { ALICE, BOT, renderInLobby, skipAnimations } from "./render.js";

afterEach(cleanup);

const hero = { id: "h#0", def: "hero_bard_01" };
const other = { id: "o#0", def: "hero_ranger_01" };
const card = { id: "c#0", def: "challenge_01" };
const turn = (player: string, turnNumber: number): GameEvent => ({ type: "TURN_STARTED", player, turnNumber });
const rolled = (roll: string, player: string): GameEvent => ({ type: "DICE_ROLLED", roll, player, dice: [3, 4], bonus: 0, total: 7, rollKind: "heroEffect", hero });
const side = (roll: string, player: string, which: "challenger" | "defender"): GameEvent => ({ type: "DICE_ROLLED", roll, player, dice: [3, 4], bonus: 0, total: 7, rollKind: "challenge", side: which, target: hero });

const shape = (events: GameEvent[]) => history(events).map((e) => [e.kind, e.player, e.result, e.events.length]);

describe("history", () => {
  it("makes one tile of a play, the Challenge on it and how that went", () => {
    expect(
      shape([
        turn("a", 1),
        { type: "CHALLENGE_WINDOW_OPENED", player: "a", card: hero },
        { type: "CHALLENGE_PLAYED", player: "b", card, defender: "a", target: hero },
        side("r1", "b", "challenger"),
        side("r2", "a", "defender"),
        { type: "MODIFIER_PLAYED", player: "b", card, roll: "r1", value: 4, total: 11 },
        { type: "CHALLENGE_RESOLVED", challenger: "b", defender: "a", target: hero, challengerTotal: 11, defenderTotal: 7, succeeded: true } as GameEvent,
      ]),
    ).toEqual([
      ["turn", "a", null, 1],
      ["play", "a", "bad", 6],
    ]);
  });

  it("makes one tile of a roll, its outcome and what the effect did", () => {
    expect(
      shape([
        turn("a", 1),
        rolled("r1", "a"),
        { type: "ROLL_RESOLVED", roll: "r1", player: "a", total: 7, rollKind: "heroEffect", hero, succeeded: true },
        { type: "HERO_DESTROYED", player: "a", owner: "b", hero: other, item: null },
      ]),
    ).toEqual([
      ["turn", "a", null, 1],
      ["roll", "a", "good", 3],
    ]);
  });

  it("counts draws in a row as one tile, never as part of the roll before: an action draws too", () => {
    const draw = (player: string): GameEvent => ({ type: "CARD_DRAWN", player });
    expect(shape([rolled("r1", "a"), draw("a"), draw("a"), draw("b")])).toEqual([
      ["roll", "a", null, 1],
      ["draw", "a", null, 2],
      ["draw", "b", null, 1],
    ]);
  });

  it("starts afresh each turn: what happens next isn't put on the last turn's roll", () => {
    expect(shape([rolled("r1", "a"), turn("b", 2), { type: "ACTION_POINTS_GAINED", player: "b", amount: 1 }]).at(-1)).toEqual(["other", "b", null, 1]);
  });
});

describe("the dice on the table", () => {
  it("are the latest roll, or both sides of a Challenge, and are cleared by the next card played", () => {
    const pair = [side("r1", "b", "challenger"), side("r2", "a", "defender")];
    expect(latestDice([rolled("r0", "a"), ...pair])).toEqual(pair);
    expect(latestDice([...pair, rolled("r3", "a")])).toEqual([rolled("r3", "a")]);
    expect(latestDice([...pair, { type: "CHALLENGE_WINDOW_OPENED", player: "a", card: other }])).toEqual([]);
  });
});

describe("the History beside the table", () => {
  const players = [
    { id: "s1", name: "Alice", isBot: false },
    { id: "s2", name: "Bot 1", isBot: true },
  ];
  const start = () => newGame({ players, hands: { s1: [ALICE_HERO, CHALLENGE], s2: [BOT_HERO] } });

  async function inGame(action: Parameters<typeof step>[1], seat: string) {
    const { connection } = await renderInLobby([ALICE, BOT], seat);
    connection.receive({ t: "update", version: 1, events: [], view: viewOf(start(), seat) });
    skipAnimations();
    connection.receive(step(start(), action, seat, 2).msg);
    return within(screen.getByRole("complementary", { name: "History" }));
  }

  it("shows a play without opening anything, and its card and lines when pointed at", async () => {
    const rail = await inGame({ type: "PLAY_HERO", player: "s1", card: ALICE_HERO }, "s1");
    const tile = rail.getByRole("button", { name: "You played Placeholder Bard 1" });
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.pointerEnter(tile, { pointerType: "mouse" });
    expect(screen.getByRole("tooltip")).toHaveTextContent("Roll 8+: DRAW 2 cards.");
    expect(screen.getByRole("tooltip")).toHaveTextContent("You played Placeholder Bard 1");
    fireEvent.pointerLeave(tile, { pointerType: "mouse" });
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("never shows a card this Seat may not see", async () => {
    const rail = await inGame({ type: "DRAW_CARD", player: "s1" }, "s2");
    const tile = rail.getByRole("button", { name: "Alice drew a card" });
    act(() => tile.focus());
    expect(screen.getByRole("tooltip")).toHaveTextContent(/^Alice drew a card$/);
  });
});
