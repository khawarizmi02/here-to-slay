# Here to Slay Digital

A digital version of the *Here to Slay* card game for friends playing together, in person or online.

## Game

**Card Set**:
The cards a game is played with: either the placeholder cards that come with the game, or the Host's own local cards, kept privately on their machine. Every Seat in a Room sees the Host's Card Set.
_Avoid_: Deck (the draw pile), card data

**Decision**:
One pick that the game asks one player to make, such as a card to discard or a hero to steal. Every Decision is exactly one pick. Choosing several cards is a chain of Decisions, one per card. A "you may" Decision includes an explicit Decline option.
_Avoid_: Prompt, multi-select, choice (a `choice` is an effect op)

**Response Window**:
A pause in which several players may each answer with a card or pass. A Challenge Window follows a Hero, Item or Magic card being played and is open to everyone except the player who played it. A Modifier Window follows a roll and is open to every player, the roller included. Any response reopens the window to everyone. It closes once everyone in it has passed since the last response.
_Avoid_: Interrupt, prompt (a Response Window is not a Decision)

**Response Delay**:
The random 0.5–2.5 s that a pass in a Response Window waits before it lands, so its timing doesn't show whether the Seat held a usable card. It covers a remote Seat's pass, a bot's response, and a local Seat's pass (automatic or chosen), but only while the Room has a remote Seat. A pass made before the delay is up waits until it is. Rooms with only local Seats and bots have no Response Delay.
_Avoid_: Bot delay, response timer (the countdown a Seat with a usable card sees is separate)

**Spotlight**:
The card the latest play or roll is about, shown face-up to every player with who it belongs to, until the next play or roll replaces it. For a card played from a hand (Hero, Item, Magic, Modifier, Challenge) it is that card; for an attack it is the monster; for a hero's ability roll it is that hero.
_Avoid_: Now playing (the brief line shown while an event animates), card in limbo (a card waiting in its Challenge Window), played card

**History**:
The tiles down the side of the table, newest first: one for each play, roll, attack, draw, discard or pull, with everything that came of it, such as a Challenge or an effect. Each Seat's History shows only what that Seat may see.
_Avoid_: Game log (every event in words, one line each), action log (what the Room records to replay a game)

## Multiplayer

**Room**:
One game session and the players seated in it, from the lobby through game over.
_Avoid_: Lobby (the pre-game screen only), match, session

**Host**:
The player whose device runs the Room and holds the full, unredacted game state. The Host is also an ordinary player.
_Avoid_: Server, owner, admin

**Room Code**:
The short code other players enter to join a Room.
_Avoid_: Invite ID, game ID

**Seat**:
A position at the table in a Room, filled by a local player on the Host's device, a remote player, or a bot. A Room may mix all three.
_Avoid_: Slot, player slot

**Hot-Seat**:
Play where several people share the Host's device, each with their own local Seat, taking turns at the screen.
_Avoid_: Pass-and-play, local mode

**Pass-Device Step**:
The screen that hides a player's hand until the next person at a shared device confirms they have it. It appears only when the device has more than one local Seat.
_Avoid_: Handover (a returning friend taking back their Seat from a bot)

**Replay**:
A game played back from its seed, config, Seats, card definitions version and every applied action, which the Host can download as a file at game over. Opened from the first screen, the file plays the game back on that device, one action at a time, as a spectator or as one player, without contacting the relay. It only plays back under the same card definitions.
_Avoid_: Save file (the Room's own record for resuming after a refresh is the same data, but it is not a Replay until downloaded), recording
