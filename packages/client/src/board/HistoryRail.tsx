import type { GameEvent, PlayerView } from "@here-to-slay/engine";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { CardFace } from "./CardFace.js";
import { useCards } from "./cards.js";
import { history, type HistoryEntry } from "./history.js";
import { CardThumb, Icon, type IconName } from "./icons.js";
import { logLine } from "./log.js";
import { seatColour } from "./seats.js";

const KIND_ICONS: Record<Exclude<HistoryEntry["kind"], "turn" | "play">, IconName> = {
  roll: "dice",
  attack: "challenge",
  draw: "draw",
  discard: "discard",
  pull: "pull",
  other: "leader",
};

interface Open {
  key: number;
  /** Where on the screen the tile is, for its details to open beside it. */
  top: number;
}

/**
 * The History: a tile for each thing that happened, newest first, always in
 * sight at the side of the table. Pointing at a tile, focusing it or tapping
 * it opens its card and every log line behind it. `children` sits under it.
 */
export function HistoryRail({ view, events, children }: { view: PlayerView; events: GameEvent[]; children?: ReactNode }) {
  const cards = useCards();
  const [open, setOpen] = useState<Open | null>(null);
  const entries = useMemo(() => history(events).reverse(), [events]);
  const shown = open === null ? undefined : entries.find((e) => e.key === open.key);
  const linesOf = (entry: HistoryEntry) => entry.events.map((e) => logLine(e, view, cards)).filter((l): l is string => l !== null);

  useEffect(() => {
    if (open === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <aside aria-label="History" className="history game-log">
      <ol className="history-tiles" onScroll={() => setOpen(null)}>
        {entries.map((entry) => {
          if (entry.kind === "turn") {
            return (
              <li key={entry.key} className="history-turn" style={{ "--seat": seatColour(view, entry.player) }} aria-label={linesOf(entry)[0]}>
                <span aria-hidden="true">{entry.turnNumber}</span>
              </li>
            );
          }
          const lines = linesOf(entry);
          if (lines.length === 0) return null;
          const show = (el: HTMLElement) => setOpen({ key: entry.key, top: el.getBoundingClientRect().top });
          const hide = () => setOpen((o) => (o?.key === entry.key ? null : o));
          return (
            <li key={entry.key}>
              <button
                type="button"
                className={`history-tile kind-${entry.kind}${entry.result ? ` ${entry.result}` : ""}`}
                style={{ "--seat": seatColour(view, entry.player) }}
                aria-label={lines.join(". ")}
                onPointerEnter={(e) => e.pointerType !== "touch" && show(e.currentTarget)}
                onPointerLeave={(e) => e.pointerType !== "touch" && hide()}
                onFocus={(e) => show(e.currentTarget)}
                onBlur={hide}
                onClick={(e) => show(e.currentTarget)}
              >
                {entry.card ? <CardThumb card={entry.card} /> : <span className="thumb back"><Icon name={entry.kind === "play" ? "draw" : KIND_ICONS[entry.kind]} /></span>}
                {entry.card && entry.kind !== "play" && (
                  <span className="kind">
                    <Icon name={KIND_ICONS[entry.kind]} />
                  </span>
                )}
                {(entry.kind === "draw" || entry.kind === "discard" || entry.kind === "pull") && entry.events.length > 1 && <span className="count">{entry.events.length}</span>}
              </button>
            </li>
          );
        })}
      </ol>
      {children}
      {shown && open && (
        <div role="tooltip" className="history-details" style={{ "--top": `${open.top}px`, "--seat": seatColour(view, shown.player) }}>
          {shown.card && (
            <div className={`card card-${cards.def(shown.card)?.type ?? "unknown"}`}>
              <CardFace card={shown.card} />
            </div>
          )}
          <ol>
            {linesOf(shown).map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ol>
        </div>
      )}
    </aside>
  );
}
