import type { CardView as Card } from "@here-to-slay/engine";
import type { PointerEvent } from "react";
import { CardArt } from "./art.js";
import { cardSubtitle, useCards } from "./cards.js";
import { cardIcon, cardTone, Icon } from "./icons.js";

/** Leans the card towards the pointer and moves the light on it. Written straight to the element: a render per pointer move would be waste. */
function lean(e: PointerEvent<HTMLElement>) {
  if (e.pointerType === "touch") return;
  const el = e.currentTarget;
  const box = el.getBoundingClientRect();
  if (box.width === 0) return;
  const x = (e.clientX - box.left) / box.width;
  const y = (e.clientY - box.top) / box.height;
  el.style.setProperty("--lean-x", `${((0.5 - y) * 16).toFixed(1)}deg`);
  el.style.setProperty("--lean-y", `${((x - 0.5) * 20).toFixed(1)}deg`);
  el.style.setProperty("--light-x", `${(x * 100).toFixed(0)}%`);
  el.style.setProperty("--light-y", `${(y * 100).toFixed(0)}%`);
}

function straighten(e: PointerEvent<HTMLElement>) {
  for (const p of ["--lean-x", "--lean-y", "--light-x", "--light-y"]) e.currentTarget.style.removeProperty(p);
}

/** The printed side of a card (§12.4): drawn with HTML and CSS, under its art when it has any. */
export function CardFace({ card }: { card: Card }) {
  const cards = useCards();
  const def = cards.def(card);
  return (
    <div className="card-face" data-tone={cardTone(def)} onPointerMove={lean} onPointerLeave={straighten}>
      <strong className="card-name">{cards.name(card)}</strong>
      {def && <span className="card-subtitle">{cardSubtitle(def)}</span>}
      <span className="card-emblem">
        <Icon name={cardIcon(def)} />
      </span>
      {def?.text && <span className="card-text">{def.text}</span>}
      <CardArt card={card} />
      <span className="card-light" aria-hidden="true" />
    </div>
  );
}
