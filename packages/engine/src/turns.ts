import { decisionOptions, openDecision, type DecisionResolver } from "./decisions.js";
import { fromPlayer, playerState } from "./players.js";
import { handLimit, hasRule, passiveSourcesAt } from "./passives.js";
import { shuffle } from "./rng.js";
import { effectFrame, pushTriggers, runStack } from "./stack.js";
import { checkWin } from "./wins.js";
import type { CardIndex, CardInstanceId, GameEvent, GameState, PlayerId, TurnFrame } from "./types.js";

/** Cards a Discard and Redraw draws (§3.5). */
export const REDRAW_COUNT = 5;

/**
 * Draws up to `count` cards from the top of the main deck into `player`'s
 * hand, announcing each to the drawer only. When the deck runs out, even in
 * the middle, the discard pile is shuffled to make a new one
 * (`reshuffleDiscardWhenDeckEmpty`); with nothing left to draw, it stops short.
 * The drawer's onCardDrawn passives go on the stack, once per card, the first
 * card's on top.
 */
export function drawCards(defs: CardIndex, state: GameState, player: PlayerId, count: number, events: GameEvent[]): void {
  const p = playerState(state, player);
  const drawn: CardInstanceId[] = [];
  for (let i = 0; i < count; i++) {
    if (state.mainDeck.length === 0) reshuffleDiscardPile(state, events);
    const card = state.mainDeck.shift();
    if (card === undefined) break;
    p.hand.push(card);
    drawn.push(card);
    events.push({ type: "CARD_DRAWN", player, card: { id: card, def: state.cards[card]! } });
  }
  for (const card of drawn.reverse()) pushTriggers(defs, state, player, "onCardDrawn", { card });
}

/** Whether a draw would get a card: the deck has one, or the discard pile can be reshuffled into it. */
export function canDraw(state: GameState): boolean {
  return state.mainDeck.length > 0 || (state.config.reshuffleDiscardWhenDeckEmpty && state.discardPile.length > 0);
}

/**
 * Shuffles the discard pile under whatever is left of the main deck, if
 * `reshuffleDiscardWhenDeckEmpty` allows: as a draw does when the deck runs out.
 */
export function reshuffleDiscardPile(state: GameState, events: GameEvent[]): void {
  if (!state.config.reshuffleDiscardWhenDeckEmpty || state.discardPile.length === 0) return;
  let shuffled: CardInstanceId[];
  [shuffled, state.rng] = shuffle(state.discardPile, state.rng);
  state.mainDeck = [...state.mainDeck, ...shuffled];
  state.discardPile = [];
  events.push({ type: "DECK_RESHUFFLED", cards: shuffled.length });
}

/** Discard and Redraw (§3.5): the whole hand goes face up to the discard pile, then the player draws 5. */
export function discardAndRedraw(defs: CardIndex, state: GameState, player: PlayerId, events: GameEvent[]): void {
  for (const card of [...playerState(state, player).hand]) discardFromHand(state, player, card, events);
  drawCards(defs, state, player, REDRAW_COUNT, events);
}

/**
 * Why `player` can't take the PULL_CARD action now, AP apart (`spendApToPull`,
 * §5.4): null when no card of theirs grants it, undefined when they can.
 */
export function pullProblem(defs: CardIndex, state: GameState, player: PlayerId): string | null | undefined {
  if (!hasRule(defs, state, player, "spendApToPull")) return null;
  if (playerState(state, player).pulledThisTurn) return "Already pulled this turn";
  if (!state.players.some((p) => p.id !== player && p.hand.length > 0)) return "No other player has cards";
  return undefined;
}

/**
 * PULL_CARD (`spendApToPull`, §5.4): once per turn, `player` picks another
 * player with cards in hand (a `choosePlayer` Decision) and pulls one at
 * random, as a `pull` effect whose source is the card granting the rule.
 */
export function pullCard(defs: CardIndex, state: GameState, player: PlayerId, events: GameEvent[]): void {
  playerState(state, player).pulledThisTurn = true;
  const { source } = passiveSourcesAt(defs, state, player, "rule").find((s) => s.passive.handler === "spendApToPull")!;
  state.stack.push(effectFrame({ op: "pull", from: { choose: "otherWithCards" }, amount: 1 }, player, player, source));
  runStack(defs, state, events);
}

/**
 * Starts `player`'s turn (§3.4, §6.3): fresh AP and a fresh roll for every
 * hero in play, then start-of-turn passives, then the optional free draw
 * (`drawAtStartOfTurn`). A hero rolls only on its owner's turn, so resetting
 * them all leaves a hero stolen mid-turn with the flag it had for that turn.
 * Any protection `player` put on their party ends, and every player's cards
 * can be challenged again and rolls without a turn's roll bonus. Under
 * `winCheckTiming: "startOfTurn"`, `player` wins here, before anything else
 * in the turn, if they meet a win condition.
 */
export function startTurn(defs: CardIndex, state: GameState, player: PlayerId, events: GameEvent[]): void {
  state.activePlayer = player;
  state.actionPoints = state.config.actionPointsPerTurn;
  for (const p of state.players) for (const hero of p.party) hero.rolledThisTurn = false;
  // A party protected "until your next turn" is open again (`protectParty`).
  playerState(state, player).protectedFrom = [];
  // A turn's `cannotBeChallenged` ends with that turn.
  for (const p of state.players) p.unchallengeable = false;
  // So does a turn's `rollBonusThisTurn`.
  for (const p of state.players) p.rollBonusThisTurn = 0;
  // And a turn's PULL_CARD (`spendApToPull`).
  for (const p of state.players) p.pulledThisTurn = false;
  state.phase = { kind: "action" };
  events.push({ type: "TURN_STARTED", player, turnNumber: state.turnNumber });
  // Under "startOfTurn" a player wins only here, if they still meet a win condition as their turn starts.
  if (state.config.winCheckTiming === "startOfTurn") {
    checkWin(defs, state, events, player);
    if (state.winner !== null) return;
  }
  state.stack.push({ kind: "turn", step: "startDraw" });
  pushTriggers(defs, state, player, "onTurnStart");
  runStack(defs, state, events);
}

/** The free draw at the start of a turn, once the start-of-turn passives are done. */
function startDraw(defs: CardIndex, state: GameState, events: GameEvent[]): void {
  if (state.config.drawAtStartOfTurn) drawCards(defs, state, state.activePlayer, 1, events);
}

/**
 * Ends the turn once nothing is left to do in it (§6.3): its AP is spent and
 * nothing is resolving. Call it after every action.
 */
export function settleTurn(defs: CardIndex, state: GameState, events: GameEvent[]): void {
  if (state.phase.kind === "action" && state.actionPoints <= 0 && state.pendingDecision === null) endTurn(defs, state, events);
}

/**
 * Ends the active player's turn (§3.4, §6.3): end-of-turn passives, then the
 * hand-limit discard, so nobody passes the turn over the limit, then the next
 * player's turn, clockwise.
 */
export function endTurn(defs: CardIndex, state: GameState, events: GameEvent[]): void {
  state.stack.push({ kind: "turn", step: "end" });
  pushTriggers(defs, state, state.activePlayer, "onTurnEnd");
  runStack(defs, state, events);
}

/** Steps a TurnFrame: the rest of the turn's start or end. */
export function turnStep(defs: CardIndex, state: GameState, frame: TurnFrame, events: GameEvent[]): void {
  state.stack.pop();
  if (frame.step === "startDraw") return startDraw(defs, state, events);
  state.phase = { kind: "turnEnd", discarded: 0 };
  continueTurnEnd(defs, state, events);
}

/**
 * Runs the end of the turn on: asks for the next hand-limit discard, one
 * card per Decision, or, once the hand is within the limit, passes the turn.
 */
function continueTurnEnd(defs: CardIndex, state: GameState, events: GameEvent[]): void {
  if (state.phase.kind !== "turnEnd") throw new Error("Not at the end of a turn");
  const player = state.activePlayer;
  const hand = playerState(state, player).hand;
  const limit = handLimit(defs, state, player);
  if (hand.length > limit) {
    const { discarded } = state.phase;
    openDecision(
      defs,
      state,
      {
        player,
        kind: "chooseCardFromHand",
        resume: "handLimitDiscard",
        prompt: `Discard down to your hand limit of ${limit} (${discarded + 1} of ${discarded + hand.length - limit})`,
        options: decisionOptions(state, { cards: hand }),
        discard: true,
      },
      events,
      handLimitDiscarded,
    );
    return;
  }

  events.push({ type: "TURN_ENDED", player });
  const next = fromPlayer(state, player)[1 % state.turnOrder.length]!;
  state.turnNumber++;
  startTurn(defs, state, next, events);
}

/** One hand-limit discard: the card goes face up to the discard pile, and the end of the turn runs on. */
export const handLimitDiscarded: DecisionResolver = (defs, state, decision, choice, events) => {
  // The hand is over the limit, so it is never empty.
  if (choice === null || state.phase.kind !== "turnEnd") throw new Error("No card to discard for the hand limit");
  discardFromHand(state, decision.player, choice, events);
  state.phase.discarded++;
  continueTurnEnd(defs, state, events);
};

/** Moves `card` from `player`'s hand to the top of the discard pile. */
export function discardFromHand(state: GameState, player: PlayerId, card: string, events: GameEvent[]): void {
  const p = playerState(state, player);
  p.hand = p.hand.filter((c) => c !== card);
  state.discardPile.push(card);
  events.push({ type: "CARD_DISCARDED", player, card: { id: card, def: state.cards[card]! } });
}
