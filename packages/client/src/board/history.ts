import type { CardView, GameEvent, PlayerId } from "@here-to-slay/engine";

/** One tile of the History (GLOSSARY.md): something a player did, with all that came of it. */
export interface HistoryEntry {
  /** The place in the log of its first event: a key that stays put as the log grows. */
  key: number;
  kind: "turn" | "play" | "roll" | "attack" | "draw" | "discard" | "pull" | "other";
  player: PlayerId | null;
  /** The card it is about, when the Seat may see it. */
  card: CardView | null;
  /** How it went, once that is settled. */
  result: "good" | "bad" | null;
  turnNumber?: number;
  events: GameEvent[];
}

/** The card an event with no entry of its own to join is shown by. */
function cardOf(event: GameEvent): CardView | null {
  if ("card" in event && event.card) return event.card;
  if ("hero" in event) return event.hero;
  if ("monster" in event) return event.monster;
  if ("leader" in event) return event.leader;
  if ("item" in event && event.item) return event.item;
  return null;
}

function playerOf(event: GameEvent): PlayerId | null {
  if ("player" in event) return event.player;
  if (event.type === "FIRST_PLAYER_ROLLED") return event.firstPlayer;
  return event.type === "HANDS_TRADED" ? event.a : null;
}

/**
 * The log as History tiles, oldest first. A roll's Modifiers and outcome join
 * the roll, and a Challenge the card it is against, by the ids the events
 * carry. What an effect does joins the latest play, roll or attack. A draw,
 * discard or pull is always a tile of its own: the events don't say whether
 * an effect or an action caused it.
 */
export function history(events: readonly GameEvent[]): HistoryEntry[] {
  const entries: HistoryEntry[] = [];
  const byRoll = new Map<string, HistoryEntry>();
  /** The latest play of each card. */
  const byCard = new Map<string, HistoryEntry>();
  /** The latest play, roll or attack this turn: what an effect's events join. */
  let cause: HistoryEntry | null = null;

  events.forEach((event, key) => {
    const open = (kind: HistoryEntry["kind"], card: CardView | null = cardOf(event)): HistoryEntry => {
      const entry: HistoryEntry = { key, kind, player: playerOf(event), card, result: null, events: [event] };
      entries.push(entry);
      return entry;
    };
    const join = (entry: HistoryEntry | null | undefined): HistoryEntry => {
      if (!entry) return open("other");
      entry.events.push(event);
      return entry;
    };
    /** Joins the tile before when it is the same player doing the same thing. */
    const repeat = (kind: "draw" | "discard" | "pull") => {
      const last = entries.at(-1);
      if (last?.kind !== kind || last.player !== playerOf(event)) return void open(kind);
      last.events.push(event);
      last.card = cardOf(event) ?? last.card;
    };

    switch (event.type) {
      case "TURN_ENDED":
      case "MAGIC_DISCARDED":
      case "MONSTER_SLAIN":
        return;
      case "TURN_STARTED":
        cause = null;
        open("turn", null).turnNumber = event.turnNumber;
        return;
      case "CARD_DRAWN":
        return repeat("draw");
      case "CARD_DISCARDED":
        return repeat("discard");
      case "CARD_PULLED":
        return repeat("pull");
      case "CHALLENGE_WINDOW_OPENED":
        cause = open("play");
        byCard.set(event.card.id, cause);
        return;
      case "HERO_PLAYED":
      case "ITEM_PLAYED":
      case "MAGIC_PLAYED": {
        // The card waited in a Challenge Window, or was played under a rule that allows none.
        const waiting = byCard.get(event.card.id);
        cause = waiting ? join(waiting) : open("play");
        byCard.delete(event.card.id);
        return;
      }
      case "CHALLENGE_PLAYED":
      case "CHALLENGE_TIED":
        join(byCard.get(event.target.id));
        return;
      case "CHALLENGE_RESOLVED": {
        const entry = join(byCard.get(event.target.id));
        if (event.succeeded) {
          entry.result = "bad";
          byCard.delete(event.target.id);
        }
        return;
      }
      case "DICE_ROLLED":
        if (event.rollKind === "challenge") byRoll.set(event.roll, join(byCard.get(event.target.id)));
        else {
          cause = open(event.rollKind === "monsterAttack" ? "attack" : "roll");
          byRoll.set(event.roll, cause);
        }
        return;
      case "MODIFIER_PLAYED":
      case "ROLL_ADJUSTED":
        join(byRoll.get(event.roll));
        return;
      case "ROLL_RESOLVED": {
        const entry = join(byRoll.get(event.roll));
        if (event.rollKind === "heroEffect") entry.result = event.succeeded ? "good" : "bad";
        else entry.result = event.outcome === "slain" ? "good" : event.outcome === "defeated" ? "bad" : null;
        return;
      }
      case "LEADER_CHOSEN":
      case "FIRST_PLAYER_ROLLED":
      case "GAME_WON":
      case "DECK_RESHUFFLED":
        open("other");
        return;
      default:
        join(cause);
    }
  });
  return entries;
}
