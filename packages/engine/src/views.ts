import { clone } from "./clone.js";
import { awaitingResponses, openWindow } from "./windows.js";
import { getLegalActions } from "./rules.js";
import { getBlockedActions } from "./blocked.js";
import type { CardIndex, CardInstanceId, CardView, GameEvent, GameState, PlayerId, PlayerView } from "./types.js";

/** The whole Decision for the player who must answer; everyone else learns only who that is. */
function pendingDecisionFor(state: GameState, viewer: PlayerId | "spectator"): PlayerView["pendingDecision"] {
  const decision = state.pendingDecision;
  if (decision === null) return null;
  return decision.player === viewer ? clone(decision) : { player: decision.player };
}

/** The open Response Window, which is public: who it waits on, and the card a Challenge Window is about or a Modifier Window's rolls. */
function responseWindowView(state: GameState): PlayerView["responseWindow"] {
  const window = openWindow(state);
  if (window === undefined) return null;
  const awaiting = awaitingResponses(state, window);
  if (window.kind === "modifierWindow") return { kind: "modifier", awaiting, rolls: clone(window.rolls) };
  return { kind: "challenge", awaiting, player: window.player, card: { id: window.card, def: state.cards[window.card]! } };
}

/** One player's redacted view (TECHNICAL_DESIGN.md §9). Shares nothing with `state`. */
export function getPlayerView(defs: CardIndex, state: GameState, viewer: PlayerId | "spectator"): PlayerView {
  const card = (id: CardInstanceId): CardView => ({ id, def: state.cards[id]! });
  const me = state.players.find((p) => p.id === viewer);
  return {
    me: viewer,
    config: { ...state.config },
    phase: { ...state.phase },
    turnNumber: state.turnNumber,
    activePlayer: state.activePlayer,
    turnOrder: [...state.turnOrder],
    actionPoints: state.actionPoints,
    players: state.players.map((p) => ({
      id: p.id,
      name: p.name,
      isBot: p.isBot,
      leader: p.leader === null ? null : card(p.leader),
      handCount: p.hand.length,
      party: p.party.map((h) => ({
        hero: card(h.instanceId),
        item: h.equippedItem === null ? null : card(h.equippedItem),
        rolledThisTurn: h.rolledThisTurn,
      })),
      slainMonsters: p.slainMonsters.map(card),
    })),
    hand: me ? me.hand.map(card) : [],
    mainDeckCount: state.mainDeck.length,
    monsterDeckCount: state.monsterDeck.length,
    discardPile: state.discardPile.map(card),
    activeMonsters: state.activeMonsters.map(card),
    responseWindow: responseWindowView(state),
    pendingDecision: pendingDecisionFor(state, viewer),
    firstPlayerRolls: clone(state.firstPlayerRolls),
    winner: state.winner,
    winReason: state.winReason,
    legalActions: me ? getLegalActions(defs, state, me.id) : [],
    blockedActions: me ? getBlockedActions(defs, state, me.id) : [],
  };
}

/**
 * Filters events for one player: another player's draw doesn't show the
 * card, nor does another player's take from the main deck; a pull shows it
 * only to the puller and the player pulled from, and a look at a hand shows
 * its cards only to the looker and the hand's owner (§9).
 */
export function getPlayerEvents(events: readonly GameEvent[], viewer: PlayerId | "spectator"): GameEvent[] {
  return events.map((e) => {
    if (e.type === "CARD_DRAWN" && e.player !== viewer) return { type: "CARD_DRAWN", player: e.player };
    if (e.type === "CARD_PULLED" && e.player !== viewer && e.from !== viewer) return { type: "CARD_PULLED", player: e.player, from: e.from };
    if (e.type === "CARD_SEARCHED" && e.from === "mainDeck" && e.player !== viewer) return { type: "CARD_SEARCHED", player: e.player, from: e.from };
    if (e.type === "HAND_SEEN" && e.player !== viewer && e.target !== viewer) return { type: "HAND_SEEN", player: e.player, target: e.target };
    return clone(e);
  });
}
