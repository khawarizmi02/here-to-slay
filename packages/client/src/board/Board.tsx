import { rollOutcomes, withModifier, type Action, type BlockedAction, type CardView as Card, type GameEvent, type PendingDecision, type PlayerView, type RollOutcome, type WindowRoll } from "@here-to-slay/engine";
import { motion } from "framer-motion";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Countdown } from "../shell/Countdown.js";
import type { GameProps } from "../shell/game.js";
import { CardFace } from "./CardFace.js";
import { CardsContext, DEVICE_CARDS, useCards, type CardLookup } from "./cards.js";
import { DiceOnTable } from "./dice.js";
import { eventFx, FxContext, useFx } from "./fx.js";
import { HistoryRail } from "./HistoryRail.js";
import { CardThumb, Icon } from "./icons.js";
import { logLine, nameIn, whoIn } from "./log.js";
import { RulesReference } from "./rules.js";
import { seatColour } from "./seats.js";
import { spotlight } from "./spotlight.js";
import { ZoomProvider, useZoomable } from "./zoom.js";

type Player = PlayerView["players"][number];

/** The card, monster or hero an action is about: what a blocked action calls its `subject`. */
export function subjectOf(action: Action): string | undefined {
  if ("card" in action) return action.card;
  if ("monster" in action) return action.monster;
  if ("hero" in action) return action.hero;
  return undefined;
}

/** What one control can do now: the legal actions behind it, or why it can't be used. */
interface Control {
  actions: Action[];
  /** Why it is disabled, when the engine says (§12.2, ADR-0004); null when it is enabled or nobody's reason applies. */
  reason: string | null;
}

/**
 * The rules engine's board (TECHNICAL_DESIGN.md §12): the only code that
 * reads the real PlayerView. Turn actions and decisions come from
 * `legalActions`, the reasons on disabled controls from `blockedActions`,
 * and response options from the shell. It holds no game rules.
 */
export function Board({ cards, ...props }: GameProps) {
  // A friend's Room draws from the Host's Card Set; everyone else from the device's own.
  return (
    <CardsContext.Provider value={(cards as unknown as CardLookup | undefined) ?? DEVICE_CARDS}>
      <Table {...props} />
    </CardsContext.Provider>
  );
}

function Table({ view: payload, log, playing, responseOptions, deadline, act, onGameOver }: Omit<GameProps, "cards">) {
  const cards = useCards();
  const view = payload as unknown as PlayerView;
  const events = log as unknown as GameEvent[];
  // While an event plays the view is out of date: what it offers may no longer be legal.
  const legal = playing ? [] : view.legalActions;
  const blocked = playing ? [] : view.blockedActions;
  const myTurn = view.me === view.activePlayer;
  const turnIdle = view.phase.kind === "action" && view.pendingDecision === null && view.responseWindow === null;
  const control = (type: Action["type"], subject?: string): Control => {
    const actions = legal.filter((a) => a.type === type && subjectOf(a) === subject);
    if (actions.length > 0) return { actions, reason: null };
    const why = blocked.find((b: BlockedAction) => b.type === type && b.subject === subject);
    return { actions, reason: why?.reason ?? null };
  };
  // Only the action bar says so: on every card it would be noise.
  const notYourTurn = !playing && turnIdle && !myTurn && view.me !== "spectator";

  const [rulesOpen, setRulesOpen] = useState(false);
  const fx = useMemo(() => eventFx(playing as unknown as GameEvent | null), [playing]);
  const winner = view.winner;
  useEffect(() => {
    if (winner !== null) onGameOver();
  }, [winner, onGameOver]);

  if (winner !== null) return <GameOverScreen view={view} events={events} />;

  const me = view.players.find((p) => p.id === view.me);
  const opponents = view.players.filter((p) => p.id !== view.me);

  return (
    <ZoomProvider>
      <FxContext.Provider value={fx}>
        <main className={`board${myTurn ? " my-turn" : ""}`}>
          <HistoryRail view={view} events={events}>
            <GameLog view={view} events={events} />
          </HistoryRail>

          <section aria-label="Opponents" className={`opponents${opponents.length > 3 ? " many" : ""}`} style={{ "--n": Math.max(1, opponents.length) }}>
            {opponents.map((p) => (
              <OpponentArea key={p.id} view={view} player={p} active={p.id === view.activePlayer} />
            ))}
          </section>

          <section aria-label="Centre" className="centre">
            <DeckPile view={view} />
            <MonsterRow view={view} control={control} act={act} />
            <DiscardPile view={view} />
            <div className="stage">
              <SpotlightArea view={view} events={events} />
              <DiceTray view={view} />
            </div>
          </section>

          {/* Everything the table says or asks, in one place between the monsters and the player. */}
          <div className="table-talk">
            <div className="turn-line">
              <p>
                Turn {view.turnNumber}: {myTurn ? "your turn" : `${nameIn(view, view.activePlayer)}'s turn`}
              </p>
              <button type="button" onClick={() => setRulesOpen(true)}>
                Rules
              </button>
            </div>
            <div className="talk">
              {playing && (
                <section aria-label="Now playing" className="now-playing">
                  {/* Keyed by the event's place in the log, so each one plays its own highlight. */}
                  <motion.p key={events.length} initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.15 }}>
                    {logLine(playing as unknown as GameEvent, view, cards) ?? " "}
                  </motion.p>
                </section>
              )}

              <ResponseBar view={view} responseOptions={responseOptions} deadline={deadline} act={act} />

              {view.pendingDecision && "options" in view.pendingDecision ? (
                <DecisionModal view={view} decision={view.pendingDecision} legal={legal} deadline={deadline} act={act} />
              ) : (
                view.pendingDecision && <p>Waiting for {nameIn(view, view.pendingDecision.player)} to choose…</p>
              )}

              <SeenHand view={view} events={events} />
            </div>
          </div>

          {me && (
            <section aria-label="Your area" className="player-area" style={{ "--seat": seatColour(view, me.id) }}>
              <Party player={me} control={control} act={act} />
              <ActionBar view={view} control={control} act={act} notYourTurn={notYourTurn} />
              <Hand view={view} control={control} act={act} />
            </section>
          )}

          {/* Over the board, which stays as it is: its timers keep running and nothing is sent. */}
          {rulesOpen && <RulesReference config={view.config} onClose={() => setRulesOpen(false)} />}
        </main>
      </FxContext.Provider>
    </ZoomProvider>
  );
}

type ControlFn = (type: Action["type"], subject?: string) => Control;

/**
 * A single card (§12.4). Hover, focus or a long press zooms it to be read.
 * It glows when `usable`, and reacts while an event about it plays. A card
 * that `moves` flies from where it was on the table to where it is now; only
 * one drawing of a card at a time may.
 */
export function CardView({ card, children, className, usable = false, moves = false }: { card: Card; children?: ReactNode; className?: string; usable?: boolean; moves?: boolean }) {
  const def = useCards().def(card);
  const zoomable = useZoomable(card);
  const fx = useFx(card.id);
  const classes = ["card", `card-${def?.type ?? "unknown"}`, className, usable && "usable", fx && `fx-${fx}`].filter(Boolean).join(" ");
  return (
    <motion.div
      {...zoomable}
      {...(moves ? { layoutId: card.id, transition: { type: "spring", stiffness: 700, damping: 48 } } : {})}
      className={classes}
      data-card={card.id}
    >
      <CardFace card={card} />
      {children}
    </motion.div>
  );
}

/** A card in miniature with its name, as an equipped item or a slain monster: it zooms like a whole card. */
function CardChip({ card }: { card: Card }) {
  const cards = useCards();
  const zoomable = useZoomable(card);
  return (
    <span {...zoomable} className="card-chip" data-card={card.id}>
      <CardThumb card={card} />
      <span className="chip-name">{cards.name(card)}</span>
    </span>
  );
}

/** A player's slain monsters, each zoomable. */
function SlainPile({ monsters }: { monsters: Card[] }) {
  if (monsters.length === 0) return null;
  return (
    <div className="slain">
      <span className="slain-title">Slain</span>
      {monsters.map((m) => (
        <CardChip key={m.id} card={m} />
      ))}
    </div>
  );
}

/** A button for a control: enabled with a legal action, or disabled with its reason shown and as a tooltip. */
function ControlButton({ label, control, onPick, children }: { label: string; control: Control; onPick(actions: Action[]): void; children?: ReactNode }) {
  const enabled = control.actions.length > 0;
  return (
    <span className="control">
      <button type="button" aria-label={label} disabled={!enabled} title={control.reason ?? undefined} onClick={() => enabled && onPick(control.actions)}>
        {children ?? label}
      </button>
      {control.reason && (
        <span className="reason" aria-hidden="true">
          {control.reason}
        </span>
      )}
    </span>
  );
}

function OpponentArea({ view, player, active }: { view: PlayerView; player: Player; active: boolean }) {
  return (
    <article aria-label={player.name} className={`opponent${active ? " active" : ""}`} style={{ "--seat": seatColour(view, player.id) }}>
      <header>
        <h3>
          {player.name}
          {player.isBot && " (bot)"}
        </h3>
        {/* The backs of the cards they hold: how many, and nothing more. */}
        <span className="held" aria-hidden="true">
          {Array.from({ length: Math.min(player.handCount, 10) }, (_, i) => (
            <i key={i} />
          ))}
        </span>
        <p>
          {player.handCount} {player.handCount === 1 ? "card" : "cards"} in hand · {player.slainMonsters.length} slain
        </p>
      </header>
      <div className="party">
        {player.leader && <CardView card={player.leader} className="leader" moves />}
        {player.party.map((h) => (
          <CardView key={h.hero.id} card={h.hero} moves>
            {h.item && (
              <span className="equipped">
                <CardChip card={h.item} />
              </span>
            )}
          </CardView>
        ))}
        <SlainPile monsters={player.slainMonsters} />
      </div>
    </article>
  );
}

function MonsterRow({ view, control, act }: { view: PlayerView; control: ControlFn; act(a: Action): void }) {
  const cards = useCards();
  return (
    <section aria-label="Monsters" className="monsters">
      {view.activeMonsters.map((m) => (
        <CardView key={m.id} card={m} usable={control("ATTACK_MONSTER", m.id).actions.length > 0} moves>
          <ControlButton label={`Attack ${cards.name(m)}`} control={control("ATTACK_MONSTER", m.id)} onPick={([a]) => act(a!)}>
            Attack
          </ControlButton>
        </CardView>
      ))}
    </section>
  );
}

/** The Spotlight: the card the latest play or roll is about, face-up and zoomable, and whose it is. */
function SpotlightArea({ view, events }: { view: PlayerView; events: GameEvent[] }) {
  const shown = spotlight(events, view);
  if (!shown) return null;
  return (
    <section aria-label="Spotlight" className="spotlight">
      <p>
        {whoIn(view, shown.player)} {shown.did}
      </p>
      {/* Keyed by the card, so a zoom on the one before closes when the next replaces it. */}
      <CardView key={shown.card.id} card={shown.card} />
      <DiceOnTable view={view} events={events} />
    </section>
  );
}

/**
 * Another player's hand this Seat was shown, card by card, until it closes it
 * or its next turn starts: the log line alone is easy to miss. Not shown while
 * the Seat has a Decision, or once it took a card from that hand, since then
 * the Decision itself showed the cards.
 */
function SeenHand({ view, events }: { view: PlayerView; events: GameEvent[] }) {
  const [closed, setClosed] = useState<string | null>(null);
  const at = events.map((e) => e.type === "HAND_SEEN" && e.player === view.me && e.cards !== undefined).lastIndexOf(true);
  const seen = events[at];
  if (seen?.type !== "HAND_SEEN" || seen.cards === undefined) return null;
  const key = `${view.me}:${at}`;
  const over = events.slice(at + 1).some((e) => (e.type === "TURN_STARTED" && e.player === view.me) || (e.type === "CARD_PULLED" && e.player === view.me && e.from === seen.target));
  if (over || closed === key || view.pendingDecision?.player === view.me) return null;
  const title = `${nameIn(view, seen.target)}'s hand`;
  return (
    <section aria-label={title} className="seen-hand">
      <header>
        <p>{title}, as you saw it</p>
        <button type="button" onClick={() => setClosed(key)}>
          Close
        </button>
      </header>
      {seen.cards.length === 0 ? (
        <p>No cards</p>
      ) : (
        <div className="hand">
          {seen.cards.map((c) => (
            <CardView key={c.id} card={c} />
          ))}
        </div>
      )}
    </section>
  );
}

function CardBack({ icon }: { icon: "leader" | "monster" }) {
  return (
    <span className="card-back" aria-hidden="true">
      <Icon name={icon} />
    </span>
  );
}

function DeckPile({ view }: { view: PlayerView }) {
  return (
    <div className="decks" aria-label="Decks">
      <div className="pile deck">
        <CardBack icon="leader" />
        <span>Deck ({view.mainDeckCount})</span>
      </div>
      <div className="pile deck monster-deck">
        <CardBack icon="monster" />
        <span>Monster deck ({view.monsterDeckCount})</span>
      </div>
    </div>
  );
}

function DiscardPile({ view }: { view: PlayerView }) {
  const cards = useCards();
  const top = view.discardPile.at(-1);
  return (
    <section aria-label="Discard" className="pile discard">
      {top ? <CardView key={top.id} card={top} moves /> : <span className="empty-pile" aria-hidden="true" />}
      <details>
        <summary>Discard pile ({view.discardPile.length})</summary>
        {top ? (
          <ol aria-label="Discard pile">
            {[...view.discardPile].reverse().map((c) => (
              <li key={c.id}>{cards.name(c)}</li>
            ))}
          </ol>
        ) : (
          <p>Empty</p>
        )}
      </details>
    </section>
  );
}

/**
 * The rolls a Modifier Window is open on, with their totals so far. Read
 * from the view alone, so a refresh shows the same: the dice themselves
 * play in "Now playing" and stay in the game log.
 */
function DiceTray({ view }: { view: PlayerView }) {
  if (view.responseWindow?.kind !== "modifier") return null;
  return (
    <div role="group" aria-label="Dice" className="dice-tray">
      {view.responseWindow.rolls.map((r) => (
        <span key={r.roll}>
          {nameIn(view, r.player)}'s roll: <span className="die">{r.total}</span>
        </span>
      ))}
    </div>
  );
}

/** The open Response Window, the Seat's options in it when asked, and "Waiting for responses…" when not. */
function ResponseBar({
  view,
  responseOptions,
  deadline,
  act,
}: {
  view: PlayerView;
  responseOptions: Action[] | null;
  deadline: number | null;
  act(a: Action): void;
}) {
  const cards = useCards();
  const window = view.responseWindow;
  const handCard = (id: string) => view.hand.find((c) => c.id === id);
  return (
    <>
      {window?.kind === "challenge" && <p className="window">A Challenge Window is open on {cards.name(window.card)}</p>}
      {window?.kind === "modifier" && (
        <p className="window">{modifierWindowLine(view, window.rolls, cards)}</p>
      )}
      {/* Names nobody: who is still awaited would hint at who holds a usable card. */}
      {window && view.me !== "spectator" && !window.awaiting.includes(view.me) && (
        <p role="status" className="waiting-responses">
          Waiting for responses…
        </p>
      )}
      {responseOptions && (
        <section aria-label="Respond" className="response-bar">
          {responseOptions.map((action) => (
            <button key={JSON.stringify(action)} type="button" className={action.type === "PASS" ? "pass" : "option"} onClick={() => act(action)}>
              {"card" in action && handCard(action.card) && <CardThumb card={handCard(action.card)!} />}
              {responseLabel(action, view, handCard, cards)}
            </button>
          ))}
          {deadline !== null && <Countdown deadline={deadline} />}
        </section>
      )}
    </>
  );
}

function responseLabel(action: Action, view: PlayerView, handCard: (id: string) => Card | undefined, cards: CardLookup): string {
  if (action.type === "PASS") return "Pass";
  if (action.type === "PLAY_CHALLENGE") return `Play ${cards.name(handCard(action.card) ?? action.card)}`;
  if (action.type === "PLAY_MODIFIER") {
    const name = cards.name(handCard(action.card) ?? action.card);
    const value = action.value > 0 ? `+${action.value}` : String(action.value);
    const rolls = view.responseWindow?.kind === "modifier" ? view.responseWindow.rolls : [];
    const target = rolls.findIndex((r) => r.roll === action.roll);
    if (target === -1) return `Play ${name} (${value})`;
    const modified = withModifier(rolls, action.roll!, action.value);
    const onWhose = rolls.length > 1 ? ` on ${nameIn(view, rolls[target]!.player)}'s roll` : "";
    return `Play ${name} (${value})${onWhose} → ${modified[target]!.total} (${OUTCOME_WORDS[rollOutcomes(modified, view.config)[target]!]})`;
  }
  return action.type;
}

/** What a roll leads to, as a Modifier option says it. */
const OUTCOME_WORDS: Record<RollOutcome, string> = {
  succeeds: "succeeds",
  fails: "fails",
  slain: "slain",
  nothing: "no effect",
  defeated: "defeated",
  challengeSucceeds: "Challenge succeeds",
  challengeFails: "Challenge fails",
  challengeTied: "tie, both roll again",
};

type ChallengeRoll = Extract<WindowRoll, { rollKind: "challenge" }>;

/**
 * What a Modifier Window's rolls are for: who rolls, for which card, the
 * total so far and what it needs. A Challenge's two rolls make one line,
 * with the side winning at those totals as the engine judges it.
 */
function modifierWindowLine(view: PlayerView, rolls: WindowRoll[], cards: CardLookup): string {
  const name = (id: string) => nameIn(view, id);
  const challenge = rolls.filter((r): r is ChallengeRoll => r.rollKind === "challenge");
  const challenger = challenge.find((r) => r.side === "challenger");
  const defender = challenge.find((r) => r.side === "defender");
  if (challenger && defender) {
    const [outcome] = rollOutcomes(rolls, view.config);
    const line = `${name(challenger.player)} challenges ${name(defender.player)}'s ${cards.name(challenger.target)}: ${challenger.total} vs ${defender.total}`;
    if (outcome === "challengeTied") return `${line}, tied: both would roll again`;
    const winner = outcome === "challengeSucceeds" ? challenger : defender;
    return `${line}, ${name(winner.player)} is winning`;
  }
  return rolls
    .map((r) => {
      if (r.rollKind === "heroEffect") return `${name(r.player)} rolls for ${cards.name(r.hero)}'s effect: ${r.total}, needs ${r.needs}+`;
      if (r.rollKind === "monsterAttack") return `${name(r.player)} attacks ${cards.name(r.monster)}: ${r.total}, slays on ${r.needs}+, defeated on ${r.defeatAt} or less`;
      return `${name(r.player)}'s roll: ${r.total}`;
    })
    .join("; ");
}

function DecisionModal({
  view,
  decision,
  legal,
  deadline,
  act,
}: {
  view: PlayerView;
  decision: PendingDecision;
  legal: Action[];
  deadline: number | null;
  act(a: Action): void;
}) {
  const cards = useCards();
  return (
    <div role="dialog" aria-label={decision.prompt} className="decision">
      <h3>{decision.prompt}</h3>
      {decision.options.map((option) => {
        const answer = legal.find((a) => a.type === "RESOLVE_DECISION" && a.answer.selected[0] === option.id);
        return (
          <button key={option.id} type="button" className="option" disabled={!answer} onClick={() => answer && act(answer)}>
            {option.def && <CardThumb card={{ id: option.id, def: option.def }} />}
            {optionLabel(view, option, cards)}
          </button>
        );
      })}
      {deadline !== null && <Countdown deadline={deadline} />}
    </div>
  );
}

function optionLabel(view: PlayerView, option: PendingDecision["options"][number], cards: CardLookup): string {
  if (option.label) return option.label;
  if (option.def) {
    const name = cards.name(option.def);
    const owner = view.players.find((p) => p.party.some((h) => h.hero.id === option.id));
    return owner && owner.id !== view.me ? `${name} (${owner.name})` : name;
  }
  return nameIn(view, option.id);
}

function Party({ player, control, act }: { player: Player; control: ControlFn; act(a: Action): void }) {
  const cards = useCards();
  return (
    <section aria-label="Your party" className="party">
      {player.leader && <CardView card={player.leader} className="leader" moves />}
      {player.party.map((h) => (
        <CardView key={h.hero.id} card={h.hero} usable={control("ROLL_HERO_EFFECT", h.hero.id).actions.length > 0} moves {...(h.rolledThisTurn ? { className: "rolled" } : {})}>
          {h.item && (
            <span className="equipped">
              <CardChip card={h.item} />
            </span>
          )}
          <ControlButton label={`Roll for ${cards.name(h.hero)}`} control={control("ROLL_HERO_EFFECT", h.hero.id)} onPick={([a]) => act(a!)}>
            Roll
          </ControlButton>
        </CardView>
      ))}
      <SlainPile monsters={player.slainMonsters} />
    </section>
  );
}

function ActionBar({ view, control: given, act, notYourTurn }: { view: PlayerView; control: ControlFn; act(a: Action): void; notYourTurn: boolean }) {
  const myTurn = view.me === view.activePlayer;
  const pick = ([a]: Action[]) => act(a!);
  const control: ControlFn = (type, subject) => {
    const c = given(type, subject);
    return notYourTurn ? { ...c, reason: "Not your turn" } : c;
  };
  const pull = given("PULL_CARD");
  const maxAp = Math.max(view.actionPoints, 3);
  return (
    <section aria-label="Actions" className="action-bar">
      <span className="ap" role="img" aria-label={`${myTurn ? view.actionPoints : 0} action points`}>
        {Array.from({ length: maxAp }, (_, i) => (
          <i key={i} className={myTurn && i < view.actionPoints ? "full" : ""} />
        ))}
      </span>
      <ControlButton label="Draw a card" control={control("DRAW_CARD")} onPick={pick} />
      <ControlButton label="Discard and redraw" control={control("DISCARD_AND_REDRAW")} onPick={pick} />
      {/* Only a player with a card that grants it (`spendApToPull`) has this control. */}
      {(pull.actions.length > 0 || pull.reason !== null) && <ControlButton label="Pull a card" control={pull} onPick={pick} />}
      <ControlButton label="End turn" control={control("END_TURN")} onPick={pick} />
    </section>
  );
}

/** The turn action that plays a card of this type from the hand, if any: responses are played from the Respond bar. */
function playType(card: Card, cards: CardLookup): "PLAY_HERO" | "PLAY_ITEM" | "PLAY_MAGIC" | null {
  switch (cards.def(card)?.type) {
    case "hero":
      return "PLAY_HERO";
    case "item":
    case "cursedItem":
      return "PLAY_ITEM";
    case "magic":
      return "PLAY_MAGIC";
    default:
      return null;
  }
}

/** The hint on a hand card that is only played in answer to something. */
function responseHint(card: Card, cards: CardLookup): string | null {
  const type = cards.def(card)?.type;
  if (type === "challenge") return "Play it when someone plays a card";
  if (type === "modifier") return "Play it on a roll";
  return null;
}

function Hand({ view, control, act }: { view: PlayerView; control: ControlFn; act(a: Action): void }) {
  const cards = useCards();
  const [choosing, setChoosing] = useState<string | null>(null);
  const playsFor = (card: Card): Control => {
    const type = playType(card, cards);
    return type ? control(type, card.id) : { actions: [], reason: responseHint(card, cards) };
  };
  const targets = choosing ? playsFor({ id: choosing, def: view.hand.find((c) => c.id === choosing)?.def ?? "" }).actions : [];
  return (
    <>
      <section aria-label="Your hand" className="hand" style={{ "--n": Math.max(2, view.hand.length) }}>
        {view.hand.map((card) => (
          <CardView key={card.id} card={card} usable={playsFor(card).actions.length > 0} moves>
            <ControlButton
              label={cards.name(card)}
              control={playsFor(card)}
              onPick={(actions) => {
                if (actions.length === 1) act(actions[0]!);
                else setChoosing(card.id);
              }}
            >
              Play
            </ControlButton>
          </CardView>
        ))}
      </section>
      {choosing && targets.length > 1 && (
        <section aria-label={`Equip ${cards.name(view.hand.find((c) => c.id === choosing) ?? choosing)}`} className="targets">
          <p>Which hero?</p>
          {targets.map((a) => {
            const hero = a.type === "PLAY_ITEM" ? a.targetHero : "";
            const owner = view.players.find((p) => p.party.some((h) => h.hero.id === hero));
            const heroCard = owner?.party.find((h) => h.hero.id === hero)?.hero;
            return (
              <button
                key={hero}
                type="button"
                className="option"
                onClick={() => {
                  setChoosing(null);
                  act(a);
                }}
              >
                {heroCard && <CardThumb card={heroCard} />}
                {heroCard ? cards.name(heroCard) : hero}
                {owner && owner.id !== view.me ? ` (${owner.name})` : ""}
              </button>
            );
          })}
          <button type="button" onClick={() => setChoosing(null)}>
            Cancel
          </button>
        </section>
      )}
    </>
  );
}

/**
 * What happened, one line per event, in the words of the Seat reading it,
 * newest first so the latest line shows without scrolling. It starts collapsed.
 */
function GameLog({ view, events }: { view: PlayerView; events: GameEvent[] }) {
  const cards = useCards();
  // The log only grows, so an event's place in it is a key that stays put as lines are added.
  const lines = events
    .map((event, index) => ({ index, line: logLine(event, view, cards) }))
    .filter((entry): entry is { index: number; line: string } => entry.line !== null)
    .reverse();
  return (
    <details className="full-log">
      <summary>Game log</summary>
      <ol aria-label="Game log">
        {lines.map(({ index, line }) => (
          <li key={index}>{line}</li>
        ))}
      </ol>
    </details>
  );
}

function GameOverScreen({ view, events }: { view: PlayerView; events: GameEvent[] }) {
  return (
    <main className="game-over">
      <h2>{nameIn(view, view.winner!)} wins!</h2>
      {view.winReason && <p>{view.winReason === "monsters" ? "By slaying monsters" : "With a full set of classes"}</p>}
      <table className="scores">
        <tbody>
          {view.players.map((p) => (
            <tr key={p.id}>
              <th scope="row">{p.name}</th>
              <td>
                {p.slainMonsters.length} {p.slainMonsters.length === 1 ? "monster" : "monsters"}
              </td>
              <td>
                {p.party.length} {p.party.length === 1 ? "hero" : "heroes"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <GameLog view={view} events={events} />
    </main>
  );
}
