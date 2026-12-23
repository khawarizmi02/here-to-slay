import type { CardDef } from "@here-to-slay/cards";
import type { CardView as Card } from "@here-to-slay/engine";
import { useCards } from "./cards.js";
import { CardArt } from "./art.js";

/** Every symbol the board draws, as paths on a 24 by 24 grid. */
const PATHS = {
  bard: "M9 17V5l11-2v11.5a3 3 0 1 1-2-2.8V7L11 8.300V17.500a3 3 0 1 1-2-2.800Z",
  fighter: "M20 3h-4L8 11l-2-2-1.5 1.500L7 13l-4 4 1 3 3 1 4-4 2.5 2.500L15 18l-2-2 8-8V4Z",
  guardian: "M12 2 4 5v6c0 5.2 3.4 9.2 8 11 4.6-1.8 8-5.8 8-11V5Zm0 4.5 4 1.600V11c0 3.2-1.6 5.7-4 7.200Z",
  ranger: "M21 3h-7l2.600 2.600L6 16.200H3L2 21l4.800-1v-3L17.400 6.4 21 10ZM4 4c6-1 9 1 11 3l-1.4 1.400C11.500 6.5 9 5.3 5 6Zm16 16c1-6-1-9-3-11l-1.4 1.400c1.900 2.1 3.1 4.6 2.4 8.600Z",
  thief: "M2 8c4-2 7-1 10 1 3-2 6-3 10-1 0 5-2.5 9-6 9-2 0-3-1.5-4-3-1 1.5-2 3-4 3-3.5 0-6-4-6-9Zm4 3c.5 1.5 2 2.3 4 2-.5-1.8-2-2.5-4-2Zm12 0c-2-.5-3.5.2-4 2 2 .3 3.5-.5 4-2Z",
  wizard: "M12 1l3.500 13H20c1.500 0 2 1 2 2 0 2.5-4.5 4-10 4S2 18.5 2 16c0-1 .5-2 2-2h4.500Zm0 7-1 2-2 .3 1.5 1.4-.4 2L12 12.700l1.900 1-.4-2L15 10.300l-2-.3Z",
  item: "M7 3h10l4 6-9 12L3 9Zm1.200 2L6 8.300h3.500L11 5Zm4.800 0 1.5 3.300H18L15.800 5ZM6.600 10.300l3.700 5-1.2-5Zm4.500 0L12 15l.9-4.700Zm3.800 0-1.2 5 3.7-5Z",
  cursedItem: "M12 2c5 0 9 3.5 9 8 0 3-1.5 5-4 6.500V21h-2.500v-2.500h-1.300V21h-2.400v-2.500H9.500V21H7v-4.500C4.500 15 3 13 3 10c0-4.5 4-8 9-8ZM8.500 9a2.200 2.2 0 1 0 0 4.4 2.2 2.2 0 0 0 0-4.400Zm7 0a2.200 2.2 0 1 0 0 4.4 2.2 2.2 0 0 0 0-4.400Z",
  magic: "M12 1.500c.8 6 3.5 9.2 10.5 10.500C15.500 13.3 12.8 16.5 12 22.5 11.2 16.5 8.5 13.3 1.5 12 8.5 10.7 11.2 7.5 12 1.500Z",
  modifier: "M9 2h6v2h-1v5l5.500 9.500A2.300 2.3 0 0 1 17.5 22h-11a2.300 2.3 0 0 1-2-3.500L10 9V4H9Zm2.500 8-3 5h7l-3-5Z",
  challenge: "M3 2h4l5 6.500L17 2h4v4l-6 5.7 3.3 3.3 1.7-1.5 1.5 1.5-2.3 2.300L22 20l-2 2-2.7-2.800L15 21.5 13.5 20l1.500-1.7-3-3.3-3 3.3 1.5 1.700L9 21.500l-2.3-2.300L4 22l-2-2 2.8-2.700L2.500 15 4 13.5 5.7 15 9 11.7 3 6Z",
  leader: "M2 6l5 4 5-7 5 7 5-4-2.5 12h-15ZM4.500 19.500h15V22h-15Z",
  monster: "M3 2c1 4 3 5 5 5.500C9.300 6.5 10.6 6 12 6s2.700.5 4 1.500C18 7 20 6 21 2c2 5 .5 8-1.5 9.5.3 1 .5 2 .5 3 0 1.5-1 2.5-2 3l-1 4-2-2.5-1 2.5-2-2.5-2 2.5-1-2.500L7 21.500l-1-4c-1-.5-2-1.5-2-3 0-1 .2-2 .5-3C2.500 10 1 7 3 2Zm4 9c0 1.8 1.3 3 3.5 3C10.500 12.2 9.2 11 7 11Zm10 0c-2.2 0-3.5 1.2-3.5 3 2.2 0 3.5-1.2 3.5-3Z",
  dice: "M5 2h14a3 3 0 0 1 3 3v14a3 3 0 0 1-3 3H5a3 3 0 0 1-3-3V5a3 3 0 0 1 3-3Zm2.500 3.500a2 2 0 1 0 0 4 2 2 0 0 0 0-4Zm4.500 4.500a2 2 0 1 0 0 4 2 2 0 0 0 0-4Zm4.500 4.500a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z",
  draw: "M4 5l10-3 1 2.500H9A3 3 0 0 0 6 7.500V15ZM9 6h9a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Zm3.500 4v3h-3v2h3v3h2v-3h3v-2h-3v-3Z",
  discard: "M7 2h10a2 2 0 0 1 2 2v9h-4v5H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Zm10 13h2v3h3l-4 4.5-4-4.500h3Z",
  pull: "M4 11V6a1.500 1.5 0 0 1 3 0v4h1V3.500a1.500 1.5 0 0 1 3 0V10h1V2.500a1.500 1.5 0 0 1 3 0V10h1V5a1.500 1.5 0 0 1 3 0v10c0 4-3 7-7 7s-6-2-8-6l-2-4a1.500 1.5 0 0 1 2-1Z",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, className }: { name: IconName; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={`icon${className ? ` ${className}` : ""}`}>
      <path d={PATHS[name]} fill="currentColor" fillRule="evenodd" />
    </svg>
  );
}

/** The symbol of a card: its class for a hero, otherwise its type. */
export function cardIcon(def: CardDef | undefined): IconName {
  if (def === undefined) return "draw";
  return def.type === "hero" ? def.class : def.type;
}

/** The colour family a card is drawn in: its class when it has one, otherwise its type. */
export function cardTone(def: CardDef | undefined): string {
  if (def === undefined) return "unknown";
  return def.type === "hero" || def.type === "leader" ? def.class : def.type;
}

/** A card in miniature: a close crop of its art, or its symbol without any. It says nothing: what holds it names the card. */
export function CardThumb({ card }: { card: Card }) {
  const def = useCards().def(card);
  return (
    <span className="thumb" data-tone={cardTone(def)} data-type={def?.type} aria-hidden="true">
      <Icon name={cardIcon(def)} />
      <CardArt card={card} />
    </span>
  );
}
