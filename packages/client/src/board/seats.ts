import type { PlayerId, PlayerView } from "@here-to-slay/engine";

const OWN = "#5cc3e8";
const OTHERS = ["#ee6c4d", "#b98be8", "#8fca62", "#f0a63c", "#ee86b7", "#d8d2bd"];

/** The colour that marks a player's things at this Seat's table: always the same one for the Seat's own. */
export function seatColour(view: PlayerView, player: PlayerId | null): string {
  if (player === null) return "#a89a84";
  if (player === view.me) return OWN;
  return OTHERS[view.players.filter((p) => p.id !== view.me).findIndex((p) => p.id === player) % OTHERS.length] ?? "#a89a84";
}

/** React's styles, with this board's custom properties. */
declare module "react" {
  interface CSSProperties {
    [custom: `--${string}`]: string | number | undefined;
  }
}
