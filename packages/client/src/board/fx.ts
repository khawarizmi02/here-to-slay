import type { GameEvent } from "@here-to-slay/engine";
import { createContext, useContext } from "react";

/** How a card reacts while an event about it plays. */
export type Fx = "active" | "success" | "fail" | "hit" | "lost";

/** The cards the event playing now is about, and how each reacts. */
export function eventFx(event: GameEvent | null): Readonly<Record<string, Fx>> {
  switch (event?.type) {
    case "DICE_ROLLED":
      if (event.rollKind === "heroEffect") return { [event.hero.id]: "active" };
      if (event.rollKind === "monsterAttack") return { [event.monster.id]: "hit" };
      return { [event.target.id]: "hit" };
    case "ROLL_RESOLVED":
      if (event.rollKind === "heroEffect") return { [event.hero.id]: event.succeeded ? "success" : "fail" };
      return { [event.monster.id]: event.outcome === "slain" ? "lost" : event.outcome === "defeated" ? "active" : "fail" };
    case "CHALLENGE_PLAYED":
      return { [event.target.id]: "hit" };
    case "CHALLENGE_RESOLVED":
      return { [event.target.id]: event.succeeded ? "lost" : "success" };
    case "ITEM_PLAYED":
      return { [event.hero.id]: "active" };
    case "HERO_STOLEN":
    case "HERO_DESTROYED":
    case "HERO_SACRIFICED":
      return { [event.hero.id]: "lost" };
    default:
      return {};
  }
}

export const FxContext = createContext<Readonly<Record<string, Fx>>>({});

export function useFx(cardId: string): Fx | undefined {
  return useContext(FxContext)[cardId];
}
