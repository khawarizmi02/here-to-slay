import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { GameEvent } from "@here-to-slay/protocol";
import { ALICE_HERO, BOT_HERO, CHALLENGE, newGame, update } from "./real-game.js";
import { ALICE, BOT, renderInLobby, skipAnimations } from "./render.js";

afterEach(cleanup);

const players = [
  { id: "s1", name: "Alice", isBot: false },
  { id: "s2", name: "Bot 1", isBot: true },
];
const theirs = [
  { id: BOT_HERO, def: "hero_wizard_01" },
  { id: CHALLENGE, def: "challenge_01" },
];
const seen = { type: "HAND_SEEN", player: "s1", target: "s2", cards: theirs };
const table = newGame({ players, hands: { s1: [ALICE_HERO], s2: [BOT_HERO, CHALLENGE] } });

/** Alice's screen, with animations skipped, after an update for each list of events. */
async function after(...updates: Record<string, unknown>[][]) {
  const client = await renderInLobby([ALICE, BOT], "s1");
  client.connection.receive(update(table, "s1", 1));
  skipAnimations();
  updates.forEach((events, i) => client.connection.receive({ ...update(table, "s1", i + 2), events: events as unknown as GameEvent[] }));
  return client;
}

const panel = () => screen.queryByRole("region", { name: "Bot 1's hand" });

describe("a hand the player was shown", () => {
  it("stays on screen, card by card, until the player closes it", async () => {
    const { user } = await after([seen], [{ type: "TURN_ENDED", player: "s1" }, { type: "TURN_STARTED", player: "s2", turnNumber: 2 }]);
    expect(within(panel()!).getAllByRole("figure").map((f) => f.getAttribute("aria-label"))).toEqual(["Placeholder Wizard 1", "Placeholder Challenge"]);

    await user.click(within(panel()!).getByRole("button", { name: "Close" }));
    expect(panel()).toBeNull();
  });

  it("goes when the player's next turn starts", async () => {
    await after([seen], [{ type: "TURN_STARTED", player: "s1", turnNumber: 3 }]);
    expect(panel()).toBeNull();
  });

  it("isn't shown once the player took a card from it", async () => {
    await after([seen, { type: "CARD_PULLED", player: "s1", from: "s2", card: theirs[0] }]);
    expect(panel()).toBeNull();
  });

  it("isn't shown to a player who only knows somebody looked", async () => {
    await after([{ type: "HAND_SEEN", player: "s2", target: "s1" }]);
    expect(screen.queryByRole("region", { name: "Alice's hand" })).toBeNull();
  });
});
