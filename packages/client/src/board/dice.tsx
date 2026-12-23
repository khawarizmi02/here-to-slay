import type { GameEvent, PlayerView } from "@here-to-slay/engine";
import { whoIn } from "./log.js";

/** Which of a die face's nine places hold a pip. */
const PIPS: Record<number, number[]> = { 1: [5], 2: [1, 9], 3: [1, 5, 9], 4: [1, 3, 7, 9], 5: [1, 3, 5, 7, 9], 6: [1, 3, 4, 6, 7, 9] };

function Die({ value }: { value: number }) {
  return (
    <span className="die-face" data-value={value}>
      {(PIPS[value] ?? []).map((place) => (
        <i key={place} style={{ gridArea: `${Math.ceil(place / 3)} / ${((place - 1) % 3) + 1}` }} />
      ))}
    </span>
  );
}

type Rolled = Extract<GameEvent, { type: "DICE_ROLLED" }>;

/**
 * The dice the Spotlight's card is about: the latest roll, or both sides of
 * the latest Challenge. None once another card has been played.
 */
export function latestDice(events: readonly GameEvent[]): Rolled[] {
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]!;
    if (event.type === "CHALLENGE_WINDOW_OPENED" || event.type === "CHALLENGE_PLAYED") return [];
    if (event.type !== "DICE_ROLLED") continue;
    const before = events[i - 1];
    const pair = event.rollKind === "challenge" && before?.type === "DICE_ROLLED" && before.rollKind === "challenge" && before.target.id === event.target.id && before.side !== event.side;
    return pair ? [before, event] : [event];
  }
  return [];
}

/** Dice on the table, as they landed. The game log says the same in words. */
export function DiceOnTable({ view, events }: { view: PlayerView; events: readonly GameEvent[] }) {
  const rolls = latestDice(events);
  if (rolls.length === 0) return null;
  return (
    <div className="dice-on-table" aria-hidden="true">
      {rolls.map((r) => (
        // Keyed by the roll, so new dice tumble in.
        <div key={r.roll} className="thrown">
          <span className="thrower">{whoIn(view, r.player)}</span>
          <Die value={r.dice[0]} />
          <Die value={r.dice[1]} />
          {r.bonus !== 0 && <span className="bonus">{r.bonus > 0 ? `+${r.bonus}` : r.bonus}</span>}
        </div>
      ))}
    </div>
  );
}
