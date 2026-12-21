import { challengeVerdict, pushModifierWindow } from "./modifiers.js";
import { hasRule } from "./passives.js";
import { fromPlayer, playerState } from "./players.js";
import { pushTriggers } from "./stack.js";
import type {
  Action,
  CardIndex,
  CardInstanceId,
  CardPlayFrame,
  ChallengeDuelFrame,
  ChallengeWindowFrame,
  GameEvent,
  GameState,
  PlayerId,
} from "./types.js";

/*
 * Challenge Windows and Challenge duels (TECHNICAL_DESIGN.md §3.7, §7.2).
 * The stack holds a card play, and above it either a Challenge Window that
 * waits on the players' responses or a duel being rolled.
 */

/** Who a Challenge Window still waits on: everyone but the player who played the card, in turn order after them, who hasn't passed. */
export function awaitingChallenges(state: GameState, frame: ChallengeWindowFrame): PlayerId[] {
  return fromPlayer(state, frame.player)
    .slice(1)
    .filter((id) => !frame.passed.includes(id));
}

/** The Challenge cards in `player`'s hand, by instance id. */
function challengeCards(defs: CardIndex, state: GameState, player: PlayerId): CardInstanceId[] {
  return playerState(state, player)
    .hand.filter((c) => defs.get(state.cards[c]!)?.type === "challenge")
    .sort();
}

/** In an open Challenge Window that waits on `player`: a PLAY_CHALLENGE per Challenge card in their hand. */
export function challengeActions(defs: CardIndex, state: GameState, player: PlayerId): Action[] {
  return challengeCards(defs, state, player).map((card) => ({ type: "PLAY_CHALLENGE" as const, player, card }));
}

/**
 * PLAY_CHALLENGE (§3.7): costs no AP. The Challenge card goes to the discard
 * pile, the window closes, and the duel starts, after the defender's
 * onChallenged passives.
 */
export function playChallenge(defs: CardIndex, state: GameState, player: PlayerId, card: CardInstanceId, events: GameEvent[]): void {
  const window = state.stack.pop() as ChallengeWindowFrame;
  const play = state.stack.at(-1) as CardPlayFrame;
  play.challenges++;
  const p = playerState(state, player);
  p.hand = p.hand.filter((c) => c !== card);
  state.discardPile.push(card);
  events.push({ type: "CHALLENGE_PLAYED", player, card: view(state, card), defender: window.player, target: view(state, window.card) });
  state.stack.push({
    kind: "challengeDuel",
    challenger: player,
    defender: window.player,
    target: window.card,
    challengerRoll: null,
    defenderRoll: null,
    challengerTotal: null,
    defenderTotal: null,
    modified: false,
  });
  pushTriggers(defs, state, window.player, "onChallenged", { action: play.action, by: player });
}

/**
 * Opens a Challenge Window on `play`, unless `maxChallengesPerPlay` allows
 * no more Challenges, its player's cards can't be challenged this turn
 * (`cannotBeChallenged`), or it is an item and its player's items never can
 * (the rule `itemsCannotBeChallenged`, §5.4).
 */
export function pushChallengeWindow(defs: CardIndex, state: GameState, play: CardPlayFrame, events: GameEvent[]): void {
  if (play.challenges >= state.config.maxChallengesPerPlay) return;
  if (playerState(state, play.player).unchallengeable) return;
  if (play.action === "PLAY_ITEM" && hasRule(defs, state, play.player, "itemsCannotBeChallenged")) return;
  state.stack.push({ kind: "challengeWindow", player: play.player, card: play.card, passed: [] });
  events.push({ type: "CHALLENGE_WINDOW_OPENED", player: play.player, card: view(state, play.card) });
}

/**
 * Steps a duel: the challenger's roll, then the defender's, then one
 * Modifier Window on both, then the verdict. A tie under `challengeTieWinner:
 * "reroll"` starts the duel over: both roll again, with a new Modifier Window,
 * and the Modifiers already played stay spent. A successful Challenge sends the card to the discard pile with no
 * effect; the AP spent on it stays spent. A failed one lets the card resolve,
 * after another Challenge Window if `maxChallengesPerPlay` allows one.
 */
export function challengeDuelStep(defs: CardIndex, state: GameState, duel: ChallengeDuelFrame, events: GameEvent[]): void {
  if (duel.challengerTotal === null || duel.defenderTotal === null) {
    const side = duel.challengerTotal === null ? "challenger" : "defender";
    state.stack.push({ kind: "roll", rollId: `r${state.nextRollId++}`, roller: duel[side], rollKind: "challenge", side, target: duel.target, stage: "beforeRoll", total: null });
    return;
  }
  if (!duel.modified) {
    duel.modified = true;
    pushModifierWindow(state, [
      { roll: duel.challengerRoll!, player: duel.challenger, total: duel.challengerTotal, rollKind: "challenge", side: "challenger", target: view(state, duel.target) },
      { roll: duel.defenderRoll!, player: duel.defender, total: duel.defenderTotal, rollKind: "challenge", side: "defender", target: view(state, duel.target) },
    ]);
    return;
  }
  const { challengerTotal, defenderTotal } = duel;
  const verdict = challengeVerdict(state.config, challengerTotal, defenderTotal);
  if (verdict === "tied") {
    events.push({ type: "CHALLENGE_TIED", challenger: duel.challenger, defender: duel.defender, target: view(state, duel.target), total: challengerTotal });
    Object.assign(duel, { challengerRoll: null, defenderRoll: null, challengerTotal: null, defenderTotal: null, modified: false });
    return;
  }
  state.stack.pop();
  const play = state.stack.at(-1) as CardPlayFrame;
  const succeeded = verdict === "succeeds";
  events.push({
    type: "CHALLENGE_RESOLVED",
    challenger: duel.challenger,
    defender: duel.defender,
    target: view(state, duel.target),
    challengerTotal,
    defenderTotal,
    succeeded,
  });
  if (succeeded) {
    play.challenged = true;
    state.discardPile.push(play.card);
  } else {
    pushChallengeWindow(defs, state, play, events);
  }
}

/** Stores a Challenge roll's id and total before Modifiers in the duel it belongs to, which is on top of the stack once the roll is popped. */
export function challengeRolled(state: GameState, side: "challenger" | "defender", roll: string, total: number): void {
  const duel = state.stack.at(-1);
  if (duel?.kind !== "challengeDuel") throw new Error("A Challenge roll with no duel under it");
  if (side === "challenger") {
    duel.challengerRoll = roll;
    duel.challengerTotal = total;
  } else {
    duel.defenderRoll = roll;
    duel.defenderTotal = total;
  }
}

function view(state: GameState, card: CardInstanceId) {
  return { id: card, def: state.cards[card]! };
}
