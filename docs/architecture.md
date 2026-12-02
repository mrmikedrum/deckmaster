# Architecture

```
agent ──shell──▶ bin/deckmaster (Python) ──JSON lines, Unix socket──▶ engine (JVM, Forge embedded)
                   │ runs batches, the pilot and the decision model   │ one thread per game
                   ▼                                                  ▼
             digests, reports ◀───────────── game records (.deckmaster/runs/g<N>.jsonl) ◀┘

browser ──HTTP──▶ deckmaster game (Python) ──same socket──▶ table engine (JVM): the person's seat and Jev's
```

| Path | Language | Owns |
|------|----------|------|
| `engine/` | Java 17, Maven | Forge host: game setup, decision routing and logging, forks, snapshots, overrides, recording facts |
| `deckmaster/` | Python 3.9, stdlib only | CLI, engine client, digests, batch runner and pilot runtime, reports, the game server |
| `game/client/` | browser JavaScript, three.js | The game client: the table and the HTML around it |
| `game/tools/` | Node, Playwright | Frame-exact recordings of the client, layout audits, the look loop |
| `vendor/forge/` | Java, Forge | Upstream Forge at the pin, with our patch series; its card data is the card pool |
| `scripts/` | sh | Fetching, patching and building Forge; building the engine |
| `bench/` | Python | Fork fidelity, scenarios and model-reading experiments ([measurements](measurements.md)) |
| `agent/` | Markdown, Python | The deck partner: its guidance and skills, Scryfall search/cache, the deck audit |
| the decks repository (outside) | text + Python | Each deck's list, plan and advisor, read by `deck sync` ([Decks](#decks)) |

Decisions have to be intercepted inside Forge, so the engine is Java. Everything an agent writes or reads
(pilots, metrics, reports) is Python, so it changes without rebuilding the JVM.

## Decisions: the one seam

Forge asks each player's `PlayerController` everything: 112 abstract methods at the pinned commit. The
agent's seat is `ManualController extends PlayerControllerAi`. Each method it overrides becomes a
`Decision`: a kind, the turn, a short prompt, and numbered options labelled by card name. On the
battlefield, a label also carries what tells copies apart: P/T, counters, commander (a copy of one isn't),
tapped, token. Each option's full text (Oracle text or the whole ability) travels with it for
`decision --full`. For a permanent on the
battlefield the text is its abilities as they are now, not as printed: a clone's, gained ones, a land that
used to be a creature (Princess Yue returning as Moon with the abilities of whatever the returning card
copies). The answer is option numbers
(or a value for `number`; repeats only where the card allows them). A decision with only one legal answer
is answered as `forced` and never reaches the agent.

In manual mode, the agent decides:

- `mulligan`, and which cards to bottom;
- `play`: what to do with priority, including pass. Options are only what's legal now and payable, with no
  mana abilities, because payment is automatic.
- `number`: X, and other announced numbers, capped at what can be paid;
- `mode` (including modes that may repeat), `targets` (every targeting part of a spell or trigger),
  `confirm` (optional "may", optional triggers, and new targets for a copy, then asked as `targets`), and
  `order` (simultaneous triggers);
- `pay`: which mana abilities pay, in order, with a colour where the ability chooses one, when a creature
  could pay (`--mana always` asks for every cast, `--mana auto` never). Answering none leaves it to Forge's
  AI. Chosen abilities are activated, and the rest of the cost is paid from the pool with every source held
  back through the AI's own "held for the next spell" memory;
- `choose`: cards or players from a set. This covers searches, discards, sacrifices, reveals, scry and
  surveil, optional costs, the permanents a cost taps or sacrifices, colours, creature types, card names
  from a short list, and two-way choices such as heads or tails;
- `order`: simultaneous triggers, and cards going back to the library;
- `attack`: attackers, each with a defender;
- `block`: blocker–attacker pairs (at a table). A blocker can occur in several pairs when Forge allows it.

Forge validates an attack or block as a whole before the channel accepts the answer. The parked decision stays open
with the reason if validation fails. Choosing Auto delegates explicitly and records Forge's answer.

Every decision passes through one method (`ManualController.decide`), whoever answers it, and is logged with
its options and answer: the agent's, a forced one, Forge's AI's (`by: ai`, including the ones the agent hands
over, with `via` naming who did), and the mana sources Forge's AI tapped when nobody chose them. The log is
what a fork replays (see Forks). Forge's AI weighs its answers on a random sequence of its own, separate
from the game's shuffles.

Forge's AI still decides, recorded `unlogged` so a fork lets it choose again: card names matching a
predicate (too many to list), discard, exile and return costs, and unusual tap or sacrifice cost variants.
It also answers, unrecorded: new targets chosen by another effect (a redirect), piles, votes, dice, and the rarer prompts no example deck has needed yet. Surface any of them when
a deck needs it, following the pattern in `ManualController`.

Priority stops: the agent is asked about priority during its own main phases and whenever something is on
the stack (at a table also when it is attacked, and at the end of the turn before its own), and only when it
has a playable option; elsewhere priority passes, in every mode. `--stops all`
asks at every priority. What is playable is evaluated as if Forge's AI held no mana back and had cached
nothing, so the options never depend on what its AI was planning.

Casting follows Forge's AI sequence (`ComputerUtil.handlePlayingSpellAbility`), restated in
`ManualController.cast`, so that `ManualCostDecision` can give tap and sacrifice choices to the agent. If a
cast fails, the card goes back where it came from, and the record marks the cast as failed.

## Who answers: agent, pilot, model or Forge's AI

Each session has the set of decision kinds the agent answers; Forge's AI (`super`) answers the rest. A
manual game (`start`) asks every kind; `start --ask mulligan,play` asks only those, and `--ask none` lets
Forge's AI play the whole game. In any decision the agent can answer `ai` to hand just that one over.

Two rules keep the deciders consistent:

- Whoever chooses a play also casts it. If the agent chose the spell, its targets, modes, X and payment
  come to the agent too (an `ai` answer there hands that piece back). If Forge's AI chose it, the targets
  and X it settled on while weighing the play are kept and logged as its answers; everything else about the
  cast is asked the same way.
- Priority outside the agent's stops passes, whoever is in the seat. Forge's AI never acts on its own
  between decisions, so the log holds everything that happened.

Automated mode is the same session with something else in the agent's seat. `deckmaster run`
(`deckmaster/batch.py`) starts one session per seed, at most `--workers` at once. Each parked decision goes
first to the pilot's function for its kind, then to the decision model if the batch has a plan, then to
Forge's AI. With neither, nothing is asked and games never park. Answers carry who gave them, so the
record and the report show the share each decider took.

Forge marks some cards as ones its AI can't play well (`AI:RemoveDeck:All`; Marath, Will of the Wild, is
one). `start` and `run` name them, because Forge's AI simply never plays them; a pilot's `play` handler or
manual play can.

## Sessions and processes

One engine process per machine, so the card database (the slow part of Forge's startup) loads once.
`bin/deckmaster` builds the engine when its sources change. It starts the engine on first use and speaks one
JSON request per connection over `.deckmaster/engine.sock`. `start` restarts an idle engine whose code is
out of date; `deckmaster engine stop` ends it and every session in it. Forge's console noise goes to
`.deckmaster/engine.log`.

Each game runs on its own thread and parks at each decision. Every CLI command is a short process. Game
state is read or changed only while the game thread is parked or finished, so nothing touches it
concurrently.

## Game setup

Commander at 40 life: the agent's deck (`You`) against three passive opponents (`Opp 1`–`Opp 3`; the count
is configurable). Each opponent is Kozilek plus 99 Wastes: it keeps seven, plays a land each turn, and never
attacks or blocks. Each game thread has its own seeded RNG (`SeededRandom` installed as Forge's `MyRandom`),
so a seed replays the same draws even with games running side by side. Start with `--seed` to compare lines
on the same draws. A game runs until it ends or the agent ends it; `--turns N` is an optional cap.

## Records, digests, metrics

The engine records facts only, one JSON line each, tagged with the agent's turn:

- `start`, `turn`, `end`;
- `start` names the deck, a hash of its played cards (`deck@hash`, from `Decklist.revision`) and the seed;
- `draw`, `land`, `cast` and `activate` (with X, and `failed` when the cast didn't go through), and `paid`
  (the sources that tapped, and who chose them);
- `move` for the agent's cards changing zones, including tokens appearing;
- `life` for any player;
- `look` for cards seen by scry, surveil, reveal or search;
- `decision` (kind, prompt, option count, answer by label, and who answered: agent, pilot, model, forced,
  stated (a person's answer given ahead of the decision and applied by their client) or ai; `p` when the answerer gave its confidence; `via` naming who handed it to the AI; `unlogged` for the
  AI's choices a fork can't replay);
- `eot` at the agent's end step: lands, potential and unspent mana, hand size, creatures, other
  permanents, and the opponents' total life;
- `fork` (the fork's session, and why it failed if it did), `snapshot`, `restore`, `override`. A fork's own
  record starts with `fork` naming its parent and how many decisions it replays.

Cards are named, never numbered. Ids appear only so a card seen twice counts once.

Python derives everything else:

- **Shown after each command:** what happened since the agent last looked, on one line.
- **`deckmaster log`:** a header naming `deck@hash` and seed, then one line per turn. `--decisions` adds the
  choices, marking those the agent didn't make with who did (and the model's confidence); `--turn N` lists
  every fact.
- **`deckmaster cards`:** cards seen (drawn, scryed, surveilled, revealed; each card once) and cards played
  (lands and spells), by name. `--by-turn` splits them per turn.

Restoring a snapshot drops the abandoned line from these views; `--all` keeps it.

- **`deckmaster run` / `report`:** a batch manifest in `.deckmaster/batches/b<N>.json` lists its games. The
  report (`deckmaster/report.py`) gives per-turn averages (lands, potential and unspent mana, the share of
  games that missed a land drop, cumulative spells, damage to opponents), when the commander was cast, and
  mulligans. With a pilot or the model, it also gives the share of decisions each decider made, and the
  model's calls and cost. `--per-game` adds a line per game (open any with `--session gN log`); `--cards`
  adds, per card, how many games saw and played it.

## The decision model

A deck with a plan puts a small decision model in the agent's seat (`deckmaster/model.py`): TypeSafe's Jev,
through OpenRouter's (Jev 1.14) or Defapi's (Jev 1.13) decisions API, which take the same requests. It
doesn't generate text: it picks one of the named options and returns probabilities, and only input is
billed. The agent's reasoning is spent once, on the plan: a few
plain-language sentences on what the deck wants to do. The model then reads, at each decision:

- the plan and a line describing the table;
- the board view from `state`, plus the text of every nonbasic card in hand, on the battlefield and in the
  command zone;
- this turn so far from the record: what happened, then its latest decisions and who made them, so it can
  see when it is repeating itself;
- the decision, with each option's full text as its criterion.

That is about 2.5–6 KB a decision. A single pick is one `choice` question; attacks compare everything with
nothing. Orderings, repeatable modes, wide X ranges, long lists and mana payment go to Forge's AI. Each
answer is recorded `by: model` with the model's confidence `p`, so `log --decisions` shows how sure it was.

The model doesn't count or infer, so facts it would need to are stated: at a mulligan, how many lands the
hand holds, the colours they make, and which cards need a colour they don't, with the keep rule in the
question (two to four lands that make the colours the spells need); at a play decision with a land in
hand, whether the land drop is still there. Deck knowledge stays out of the model: a pilot file may define
`advise(state, decision, this_turn)` and return a line the model reads with the plan ("you have a mana
engine ready"); a deck's advisor is one. Played-out lines never name a drawn card, and
a line that starts with pass keeps passing that turn, so pass is never dressed up by what Forge's AI did
afterwards.

**Hybrids** (`--hybrid`). Jev works best on concrete outcomes, and Forge's AI already knows how to finish a
line, so the default compares *lines played out by Forge's AI*:

- `outcomes` (default): at each decision of the agent's own turn, Forge's AI's own pick and every option
  (up to ten) are played out, each in a fork of the game (see Forks), by Forge's AI to the start of the next
  turn (the engine ends each fork at the agent's next first main phase, so every line stops at the same
  point, whatever was asked on the way). The model reads each option's text and the board it leads to (what happened this turn with draws
  unnamed, then lands, mana next turn, cards in hand, mana left unspent, and the nonland permanents), with
  Forge's pick marked as the default selection, in one question. Forks run in parallel, and the game
  itself is never touched.
- `plain`: the model picks from the options' text; nothing is played out.

Since a line runs into the next turn, these batches run the engine two turns past `--turns` and end each
game themselves; reports ignore the extra turns. A fork that doesn't replay into the same game is counted
as drifted and that decision is asked plain. The report counts drifted forks and the decisions asked plain
because of them, and names a game whose forks all failed from some turn on: the game itself left what its
log replays, so the rest of it was played without lookahead.

**Fast mode** (`run --fast`): the model is asked from the text first, and the options are played out only
when its pick is under 0.7 confidence. It is off by default: it saved little time and cost more calls
([measurements](measurements.md)).

**Failed calls:** a call the API never answers after six retries hands that one decision to Forge's AI and
is counted in the report (`calls failed`), rather than ending a 30-minute batch, which a single outage did.

**Loop guard:** a pilot or the model can repeat itself without end (Jev declined a fetch land's search and
then refused to cancel it, over and over). After 100 decisions in one turn, Forge's AI finishes that turn;
the report counts those games and `--per-game` names the turn.

Keys come from `OPENROUTER_API_KEY` or `DEFAPI_API_KEY`, or the files `openrouter.key` and `defapi.key` in
`~/.config/deckmaster/`. The first provider with a key is used; `DECKMASTER_DECISION_PROVIDER` picks one and
`DECKMASTER_DECISION_MODEL` another model. `deckmaster model` makes one tiny call to check.

## Pilots

A pilot is a Python file passed by path, defining functions named after decision kinds (`mulligan`,
`play`, `targets`, `mode`, `number`, `confirm`, `order`, `choose`, `attack`, `pay`). Each gets the decision
as a dict (kind, turn, prompt, options, details, min, max, repeat) and returns option numbers, or `None`
to pass it on to the model or Forge's AI. Answers are recorded `by: pilot`. A pilot may also define
`advise(state, decision, this_turn)`, returning a line of guidance the decision model reads with the plan,
or `None`; a file with only `advise` is an advisor, deciding nothing itself.

**Writing an advisor.** The deck's designer knows which pieces matter; the advisor is where that knowledge
goes, and the harness parses nothing on its own. `deckmaster/advice.py` is the platform: a script declares
the deck's pieces as roles (lists of this deck's cards, optionally also a phrase from card text where a
role is better said that way) and rules of the form "when these cards or roles are in these zones, say
this". Zones are the board, the hand, the graveyard, exile and the command zone, plus what the current
decision offers to cast or activate and from where (`castable`, `castable_from`), which is how a card
castable from the graveyard or exile, or an ability on the board, gets a line of its own. Every listed
piece must be present; `any_of` names a group of which one is enough; `test` takes any further check as a
function of the position (counters, mana, tapped, played this turn); a rule's text may be a function too,
for numbers. The model reads the result as one line with the plan, so:

- say what is true about the position ("a doubler is on the board: tokens and counters come doubled",
  "Marath has 3 counters and you have 3 mana: it can make up to a 3/3 token"), not which line to take; the
  played-out options show what each line does;
- speak only when the rule holds, and keep each rule to one sentence; a line on every decision is noise;
- measure a rule on a scenario (`bench/scenarios.py`, then `bench/try.py --advisor FILE` against the same
  scenario without it) and keep it only if it moves the pick.

Each deck's advisor lives with the deck in the decks repository; `tests/fixtures/advisors/marath.py` is a frozen
example. A rule may also name what is on the stack (`stack=`), for
advice while a trigger waits to resolve. For an engine that takes several decisions, `bench/playturn.py`
sets up a position with overrides and lets the model play the turn with the advisor, then shows the
decisions it made.

Mana abilities are paid automatically and never offered as plays, with one exception: an ability whose
cost taps another permanent (Springleaf Drum, Holdout Settlement) is a choice with consequences (which
creature taps, and what triggers), so it is offered as a play; its mana waits in the pool for the next
cost. The Blue Moon deck's tap loop is played this way.
`deckmaster/pilots/commander_first.py` casts the commander whenever it's offered. A deck's advisor comes with
it from the deck database; `--pilot FILE` puts any other in its place.

## Decks

Decks are state, kept in the deck database (`deckmaster/decks.py`, SQLite in `~/.local/share/deckmaster/`): a deck
is a slug, a name and where it came from, and a series of immutable revisions, each a list (identified by the
hash game records name), the plan, and the advisor's path and hash. `deck sync` reads every `deckmaster/<slug>.json`
manifest in the decks repository, a documented folder format and the only contract between the two repositories;
a revision is added only when the list, plan or advisor changed. `deck import` adds a text decklist or a Forge
`.dck`. Commands resolve a deck argument as a manifest or decklist file if one exists, else as a slug.

## Cards Forge lacks or gets wrong

`deckmaster start` refuses a deck with cards Forge doesn't know, and names them. A missing card comes from a
newer Forge pin or a local card script, and a card that misbehaves mid-game can be corrected with an
override; see [Forge dependency](#forge-dependency) and Overrides. Each override is recorded.

## Forks

`fork` makes a new session from a parked one, parked at the same decision in the same game, for lookahead;
the parent is never touched. Forks start from a copy of the game (see Copy forks); `--forks replay` (and
`"forks": "replay"` on `start`) replays the whole game from its seed instead. Both check where they land the
same way. A fork that neither asks nor ends within 15 seconds (lines take a second or two) has stalled
(as when a stand-in player declared no attack where goaded creatures had to attack, and Forge asked again for
ever): it is ended,
recorded on its parent as a failed fork with where Forge's game thread was, and the decision is asked without
lookahead.

**Replay forks** use the same deck, seed and settings, answering every decision from the parent's log
instead of asking. Nothing weighs anything during the replay, so it is only Forge
resolving the same actions in the same order: a turn-8 position replays in about a second and a half. It
then checks it reached the same decision in the same state (a fingerprint: turn, life, mana pools, every
zone of the agent's in order, each permanent's tapped, sick, damage, counters and P/T, the stack) and
parks there, a game of its own. A mismatch ends the fork and the request fails with the first difference;
the parent is never touched. The in-place restore these replace (`snapshot`/`restore`, kept for manual play)
could not be made exact.

Replaying exactly needs Forge's AI kept out of the game's state:

- its weighing draws from the one shared random sequence (`MyRandom`), which also shuffles, so
  `SeededRandom` gives the AI a second sequence while the controller marks it as thinking;
- it decides with a time budget (`Game.AI_TIMEOUT`, 5 s), so what it does can differ between runs, which is
  why forks never let it think;
- it remembers mana sources it means to hold back, and caches costs it found unpayable, both outside the
  game state and both consulted when checking what can be paid for; the controller clears them around that
  check;
- it leaves the X it weighed on the ability; the controller resets X before listing plays;
- it reorders or empties the lists it is given (triggers while ordering them, search results while picking
  one), and a fork, which never asks it, sees them as Forge left them; the controller hands it copies;
- it makes scratch cards while weighing, so later card ids differ; the fingerprint ignores ids and sorts the
  stack, whose triggers may be ordered by id;
- Forge numbers triggers, abilities, static abilities and replacement effects from process-wide counters,
  compares them by those numbers, and sets the trigger counter back each time a game starts, which with
  games side by side hands a running game numbers its own triggers already have, so one of them is lost. A
  patch in `scripts/forge-patches/` makes the counters atomic and lets a reset only raise them; each game
  also builds from its own copy of the deck;
- it caches evaluations in a process-wide map that only its own play choice clears; the controller clears it
  at every priority, or games whose plays are chosen by others leak every card they ever saw. The map also
  compared cards by id across games, so games running side by side read each other's evaluations: a patch in
  `scripts/forge-patches/` makes it per thread;
- it answers one decision by asking the controller another (proliferate chooses its permanents through a
  further choice); choices made while the AI is answering are part of its answer and aren't logged;
- an ability activated before keeps the list of what paid for it last time, which Forge's human play path
  clears and its AI path doesn't; the controller clears it;
- Forge decides every part of a cost before paying any, so replayed mana must be produced when the mana part
  is paid, after the other parts' choices, or a sacrifice choice sees lands tapped that weren't in the
  original; a patch adds a `beforePayingMana` hook to Forge's cost decision maker for that.

Forge's AI's payment is logged as its `pay` answer from what actually happened: a patch in
`scripts/forge-patches/` tells the controller each time a mana ability makes mana, with the mana it made,
and every activation of a listed ability becomes an option, in order, one per colour where it chooses. That
covers sources that paid another mana ability's cost through the pool (a Station land's "{G}, {T}: Add {G}
for each creature") and an ability activated more than once (Crystalline Crawler). A fork activates exactly
those, abilities that cost mana last so they pay from the pool, then pays the spell from the pool.

A drift is caught as a decision or fingerprint mismatch, named in the error and in the parent's record,
and that decision is asked plain. `DECKMASTER_TRACE=1` in the engine's environment logs every priority and
attack for tracing a new one. `bench/fidelity.py` forks games at fixed turns and counts exact replays,
with Forge's AI answering (`ai`) or with every decision answered by rule (`scripted`, so a drift repeats);
run it on a deck with new mechanics before trusting comparisons on it.

### Copy forks

At each of the pilot's priority stops, a session started with copy forks keeps a copy of the game made by
Forge's `GameCopier` (with our patch, which makes a copy match the original: the stack and its abilities,
priority, the turn's history, links between cards, a token's other faces, an effect left by a player who left the game), with the log's length, the random sequence and what the
seat's AI holds in mind (mana it keeps back, cards a cost will tap). A copy fork copies that copy again, puts its own controller in the seat and passive controllers in the others,
answers the few decisions logged since, and runs Forge's game loop from there; the same decision and
fingerprint checks follow. It takes about 20-40 ms at any turn, against a replay's 0.3-1.2 s that grows with
the game, and needs no record of the other players' decisions, which is what makes lookahead possible at a
table where people play. A copy that fails costs that stop its lookahead, never the game: its forks are refused
with the error. `bench/fidelity.py --forks copy` and `bench/table_fidelity.py` measure it.

### Combat what-if

Attacks, blocks, and the beginning-of-combat editor expose a preview on their parked decision. While
the channel holds the same gate as table teardown, Forge checks pairs and whole drafts using a scratch
combat over the live cards and players. Only the live checks can certify a draft or prune an option.
The bounded search marks eligible pairs unverified when it cannot finish. Both attack editors use
these results for additions, replacements, and bulk attacks.

The preview quotes required costs using Forge's `getAttackCost` and `getBlockCost` and marks them
unverified. Forge validates the declaration before payment. A validation refusal keeps the same
decision parked for edits. Accepted declarations continue through Forge's normal payment flow,
which can drop unpaid assignments and proceed with the rest. A re-ask keeps the assignments Forge
retained. Its preview reports any validation issue, and the answer follows the same continuation as
main. Forge reports dropped assignments to the declaring seat per declaration. That seat keeps
unacknowledged reports outside the game log window. After 31 individual reports, further reports
are counted in one summary. The browser acknowledges each rendered notice using a token unique to
its Forge session. The decision record and replay use the submitted declaration.

The table and battle focus share one tally. Before the damage step they sum Forge's current
`Card.getNetCombatDamage()` for unblocked attackers aimed at each player, including assignments
from the draft. They display it as “N power unblocked.” Forge accounts for effects that assign
damage using toughness. During damage the tally reports Forge's recorded hits.

Forecasts are experimental and off by default. Set `DECKMASTER_COMBAT_FORECASTS=true` when starting
the engine to enable them. A disposable copy can contribute an outcome after live legality is checked.
It keeps cards visible to the asking seat, masks private cards, samples its own random sequence,
and checks the live and copy positions for parity. It withholds the outcome at a known divergence
or stack boundary. The copy simulates outside the capture gate. The channel and bridge recheck
decision and game identity on return. Known fidelity gaps are tracked in the
[roadmap](roadmap.md#forge-owned-game-choices).

## Tables: agents playing with people

`deckmaster table DECK[,PLAN[,PILOT]]... --people N` hosts a Commander game over Forge's network play: one agent
seat per deck, driven by the decision model with its plan and advisor, and N open seats people join from
their own Forge (Online Multiplayer, Join, the address printed). A second engine process, the table engine
(`.deckmaster/table.sock`, `table.log`), hosts it: it starts Forge's full model with a headless GUI
(`HeadlessGui`), from an assets folder of its own under `.deckmaster/table/` so Forge's user files stay out of
the person's own Forge, and runs Forge's network server and lobby. A patch lets the lobby seat our players
in its AI slots; each seat is a session (`Session.atTable`) attached to the shared game, parking its
decisions like a goldfish game. Besides its own main phases and anything on the stack, a seat stops on other
players' turns when it is attacked (declare attackers) and at the end of the turn just before its own. Its
blocks are asked (decision `block`, one option per legal blocker and attacker; blocks the rules refuse go to
Forge's AI, on the record), so the record shows them; table Jev leaves them to Forge's AI, which made every
labelled block right where Jev missed one, at no cost. Its lookahead uses copy forks in which every other player casts nothing and
attacks only as the rules force it (goad), but blocks as Forge's AI would; a copy made when the seat is attacked lets blocks be played out. A fork
is refused once another player has cast or played something since the copy, and the decision is then asked from
the text alone or left to Forge's AI. What the model doesn't answer goes to Forge's AI, Monte Carlo layer
included (its match host turns that on). If Forge's game thread dies, the table ends as an error (the stack trace
is in `table.log`) instead of waiting on a game that will never move.

The goldfish decider stays as measured; a table seat's is `deckmaster/table_model.py`, which changes only what
differs at a table through the decider's hooks (`context`, `instructions`, `explores`, `lines`, `result`): the
model reads a table framing and each other player's life, hand size, lands, board (with who attacks or blocks
whom) and commander, with their cards' text, which the engine's state view gives a table seat; it plays out its
decisions on other players' turns too, with an instruction naming the moment (end of turn, attacked, responding).
Each line's result adds what each player lost (by card id, so a permanent that transformed isn't lost) and
everyone's life, mana left unused before the seat's turn,
and what the forks can't show, since the others pass in them: how many of its creatures stay untapped to block
until its next turn and what the others' creatures could attack it for. Decisions say whether they come in the
seat's own turn (`mine`). A change to table play is measured at tables (`bench/table_scenarios.py`,
`bench/table_fidelity.py`, table reports), not on the goldfish bench. Each table writes a manifest to `.deckmaster/tables/t<N>.json` when it ends; `deckmaster table-report [tN]`
summarises it from the seats' records: the result, each player's life by round, and per agent seat who
decided, how its forks went, its commander and its development.

People need the Forge desktop app at the engine's exact build: `scripts/build-forge-client.sh` builds it from a
full Forge checkout holding the pin and the series, card scripts included. With no people seated, Forge's match host adds a
spectator, which pauses on each event as if someone watched; agent-only tables run slowly for that reason.

## The game: a person at a table

`deckmaster game` (`deckmaster/game.py`) seats a person at a table from a browser. It opens a table on the table
engine with the person in seat one, answering every decision (no `ask` list), and the other seats piloted by Jev
with each deck's plan and advisor through the same `table.play` as CLI tables; a deck without them is refused,
never stock-piloted. The person's seat is `watch`ed: it also stops on what the others put on the stack, so they
see it, and in its own combat when there is something to do besides tapping for mana: at beginning of combat if it
could attack, and after attackers and blockers are declared once it has. The beginning-of-combat decision carries
`ahead`, the attack decision that follows a pass (its kind and refs), so the client can take the attack at that stop;
the engine still asks the attack and checks its answer. An answer the client gives from what the person stated at an
earlier stop is sent with `stated` and recorded `by: stated`. The server polls the engine's `view` of that seat (`Session.view`: every zone, the stack with targets,
combat, mana, Forge's game log) and serves it to the client by long polling (`/api/view?v=N`); answers go back as
option numbers guarded by the decision's key (`/api/answer`; see the protocol below).
Mana stays the player's own: `--mana creatures` asks which sources pay when a creature could; mana abilities can
float real mana before a cast. The bridge warms Scryfall art, normal and 672 × 936 large prints into
`.deckmaster/cache/cards/` in the background as the table starts. It warms commanders and the player's deck, then prioritizes the opening
hand and visible cards as soon as Forge shows them. `deckmaster game --fill-cache` warms database decks and browser
fixtures. A running bridge handles the fill locally and remains the sole cache writer. The cache sweeps unreferenced
printing-keyed files, keeping fixture paths and every size of a catalogued print. `/api/cards` returns an entry for each
name. Unknown cards and transient lookup failures carry separate statuses and retry times so open clients can pick up a
later cache repair. A cached large print is selected immediately. Same-origin printing-specific URLs are immutable.
Three shared workers retry missing prints, and pending first-print downloads survive a restart. On a fresh page, the opening hand gets a bounded opportunity
to paint its first large print before the table's initial WebGL draw.

The [TypeScript client](game-client-architecture.md) combines a three.js table with Preact controls.
See [LOOK.md](../game/LOOK.md) for the design goals and visual checks.

### The game's protocol

What the bridge and the browser exchange. The shapes' source of truth is `game/client/src/protocol/` (Valibot
schemas with the rules in comments); `tests/fixtures/protocol/` holds real envelopes, and the producer test holds the
engine to them. The rules:

- **The envelope** (`GET /api/view?v=N`, a long poll that answers when the version passes `N`, or at once when `N` is
  ahead of a restarted bridge): `state` (`no game`, `starting`, `playing`, `over`, `error`, `reconnecting`, `interrupted`), `gen`
  (a new game, a new gen, retained on a failed start), `v`, `error` (the bridge's last error, under any state), `view` (the engine's view
  of my seat, `{}` or null before the game), `decision` (the pending one, or null), `over` (the result line), `pilots` (seat to pilot), plus
  `answer` and `build` below. The view is facts by card id and player name: players from mine in turn order, gone once
  they lose (me included); the stack top first; `turn` global, `label` per player ("T3 Dack main1"); `cost` in Forge's
  short form ("1 {G} {G}"); commander damage keyed by the commander's id as a string. A stack item carries its
  `targets`, `abilityTargets` (stack-instance ids), chosen `x` and `modes` when present. A target may be a card gone
  from the game (still named in the item's text), and a `choose` may offer hidden cards (a library search).
  Own hand cards and commanders in the command zone can carry optional `castCost` at a priority decision.
  It holds either `{mana, change}` (Forge's short mana string and `reduced`, `increased` or `changed`) or
  `{reducibleBy}` (payment mechanics such as convoke). The quote uses Forge's cost adjustments for the main spell
  before targets, modes and optional payments. Variable and split spell costs have no fixed quote.
  `combat` carries Forge's facts about the combat on the table:
  its `ordinal` in the turn, each attacker's `defender`, `defending` player (a battle's protector) and Forge's
  `blocked` verdict (it holds when the blockers leave), the `blockers`, and the combat `damage` dealt in it by `source`,
  `target` and `defender` (what the source was attacking when it hit; after prevention, summed over its damage steps;
  noncombat damage is not in it). The engine's `CombatFacts` takes them from Forge's own damage state on the game
  thread as they happen, publishes them for the view, and saves and restores them with a session snapshot; a hit
  stays counted when its source or target leaves, and nothing comes from the game log.
  Responsive empty views keep the bridge in `starting`. An opening failure can include `startFailure` (`deck` or
  `engine`). Read failures clear the decision and publish `reconnecting` while the bridge retries the same session.
  A dead engine or an exhausted recovery window publishes `interrupted` for an opened game.
  Keep the engine connection open while creating a table. The server discards creation if its requester disconnects.
  Before opening a replacement or reporting a creation timeout, the bridge closes the table and confirms closure.
- **Decisions** carry `id`, `kind`, `turn`, `prompt`, `options` (labels, which can repeat), `details`, `min`, `max`,
  `repeat`, `mine` (asked in my turn; every decision is mine to answer), and `refs` aligned with the options for what
  they point at: `play` (`{card, spell, mana?}`; pass is `{}`), `pay` (`{card, repeats?}`: `repeats` when the mana
  ability's cost does not tap its source, so the answer may take it again, one activation each), `targets` and
  `choose` (`{card}`, `{player}`, `{name}` or `{}`; a search of the library alone adds `search` to its cards, so a client
  may show copies of one card as one pile, which a scry, a surveil or a pick among revealed cards never does; a search
  of several zones names each card's zone in its label, "Forest (graveyard)"), `attack` (`{card, to}`: a player or a planeswalker's id), `block`
  (`{card, blocks}`). `mulligan`,
  `number` (no options; the answer is one value), `mode`, `confirm` and `order` have none, and neither does a `choose`
  Forge asks by label only (a colour, a creature type, a yes or no): the client gives each of its options an empty
  ref. A client shows an unknown kind by its labels.
- **Decision ids.** The engine numbers each decision it parks for a seat (`id`, strictly increasing per session; a
  decision asked again after an override or a restore gets a new one). Its `answer` command takes an optional `id`:
  the engine checks that the decision is still the one parked and claims it in one step, so an answer meant for a
  decision that has moved on, or a second answer to one, is refused ("that decision has passed") and never reaches
  the next decision. Without an `id` it answers whatever is parked, as the CLI and the pilots do.
- **Answers** (`POST /api/answer`): `{id, gen, key, answer: [1-based option numbers]}` or `{id, gen, key, defer: true}`
  (Forge's AI decides). Ids restart with each engine session, so the next game's opening mulligan can share the last
  one's id and key: `gen` (the snapshot's) names the game. Under one lock the bridge refuses an `id`, `gen` or `key`
  that is not the pending decision's ("that decision has passed") and takes the engine session whose view showed that
  decision. It then forwards the pending decision's `id` to that session. The bridge also accepts key-only answers. The key is `game.key()`:
  kind, turn, prompt, option count and the first six labels, joined by `|`, and the client computes the same
  (`protocol/key.ts`); it is not unique (the same question asked twice shares a key), which is why the id is the
  guard. Each game's watcher reads its own seat's session and publishes a view only while its gen is the newest, so
  a late view from the last game never replaces the next one's snapshot.
- **What-if** (`POST /api/what-if`): `{gen, id, revision, answer: [1-based option numbers]}` for a decision
  with `whatIf: true` (a merged play stop uses its `ahead.refs` indices). The bridge guards the generation and
  decision id before and after forwarding `what_if` to the parked engine session. The reply echoes `id` and `revision`
  and includes `committable`, an optional player-facing `reason`, verified `available` pairs,
  eligible `unverified` pairs, `costs`, and `limited` when search or experimental projection reached its budget.
  Copy identity uses each pair's verified or unverified status alongside the ordered draft.
  An attack pair for an assigned creature replaces its assignment. During attack planning,
  `allAttack` maps an addition to the largest draft verified for its defender.
  A pile drag sends optional `attackCandidates` with the unchanged draft. Forge replies with `attackSubset.additions`,
  the largest subset that can still be completed, and a `reason` when the full pile could not be added. Completion
  uses the required pairings in Forge's best declaration. The reported additions contain only dragged options.
  `paymentUnverified` and `validationUnverified` permit a final live check with `committable` false.
  With experimental forecasts enabled, an optional `outcome` has `ifUnblocked`, `players` (damage and signed life/poison deltas),
  `creatures` (id, died, final zone), individual `damage` and `assumptions`.
  The browser debounces edits by 60 ms and drops stale replies. The engine caches up to 32 completed drafts per stop.
- **Answer status**: every snapshot carries `answer`, null or `{key, id, attempt, state, error?}` for the last answer
  forwarded: `working` while the engine plays on to the next decision, then `applied`, or `refused` with the engine's
  reason. A second answer in the same game while an answer is still working is refused ("an answer is already being
  worked on"). The reply itself stays `{ok: true, attempt}` after 0.6 s, or the refusal (`{ok: false, error,
  attempt?}`) if it comes sooner. `attempt` numbers the forwarded answers, increasing for as long
  as the bridge runs (a new game advances it too, so it never repeats); the reply carries the same number, so a client
  matches a status to its own answer, and a status with a later attempt than its own, seen before its own, means its
  outcome came and went between two polls. An answer refused before it is forwarded (a passed decision, one already
  working) has none; so does a bridge from before it.
- **Build stamp**: `build` comes from `game/client/dist/build.json`. A page running a different build offers
  Reload. See [serving the client](game-client-architecture.md#serving-the-client) for build inputs and routes.
- **Client log** (`POST /api/clientlog`): `{entries: [{level, code, message, build?, rev?, stop?}]}`, at most 50
  entries a request and 50 a minute, messages at most 2 KB; other shapes get 400. Every POST's `Content-Length` must
  be a whole number of bytes (else 400) of at most 256 KB (else 413), and exactly that many bytes are read. Appended to
  `.deckmaster/clientlog.jsonl`, rotated at 1 MB with one old file kept.

## Snapshots and overrides

Snapshots use forge-game's `GameSnapshot`, the copy behind Forge's own experimental undo. They also save the
game's random sequence, so a restored line shuffles and draws exactly as before. Snapshots are taken and
restored only at a `play` decision. A restore puts the copy back into the running game, then the parked
decision is asked again from the restored state.

Forge's restore reuses cards that still exist and resets only some of their state. Three gaps made
restored games differ from the snapshot, and each is closed:

- counters and damage on surviving cards weren't put back (a patch to Forge in
  `scripts/forge-patches/`, which `bootstrap-forge.sh` applies, offered upstream);
- static abilities weren't recomputed, so a commander cast in the abandoned line couldn't be cast from the
  command zone again (`Session.restore` rechecks them);
- Forge's AI remembers cards between decisions outside the game state (`Session.restore` clears it).

Abilities put on the stack after a snapshot aren't taken back by a restore, so restore only to a snapshot
taken with an empty stack, and from a state whose stack is empty.

Overrides are commands on cards named by the agent: move between zones, create a card, set life, add or
remove counters of any type, tap, untap, destroy. Use `Name#2` for the second card of that name. Triggers
are suppressed during an override, because a correction states how the game should be; it shouldn't set
off new effects. `destroy` is the exception, asked for so that what dies triggers, though Princess Yue's
death trigger doesn't fire from it: the trigger looks back at what she was, which needs more than the
last-known-state refresh the override does. A choice an override sets off (a destroyed commander to the
command zone) goes to Forge's AI and is recorded as its answer. A waiting `play` decision is asked again
afterwards, so its options match the corrected board, and overrides are logged so a fork makes them too.

## Forge dependency

`scripts/bootstrap-forge.sh` sparse-fetches a pinned upstream commit into `vendor/forge` (gitignored),
applies our patch series as commits on its `goldfish` branch, and installs forge-core, forge-game, forge-ai
and forge-gui (the network server and match host tables use) into the local Maven repository. Headless startup (`engine/.../Forge.java`)
is the card-data part of forge-gui's `FModel.initialize`, reading card scripts from
`vendor/forge/forge-gui/res/cardsfolder`. Engine and card data always come from the same commit.

### Engine patches

`scripts/forge-patches/` is a `git format-patch` series, applied in order with `git am -3`. Each message
says why the patch exists and, in a `Goldfish-Upstream:` trailer, whether it is offered upstream
(`offer`), needs rework first, or is a hook only this host needs (`local`). Patches never implement a
card in Java (see Local card scripts). To change one, commit on `vendor/forge`'s `goldfish` branch (amend or rebase as usual), then export
the whole series again:

```bash
rm scripts/forge-patches/*.patch
git -C vendor/forge format-patch -N --zero-commit --no-signature -o "$PWD/scripts/forge-patches" \
  "$(sed -n 's/^FORGE_COMMIT=//p' scripts/bootstrap-forge.sh)..goldfish"
```

Bootstrap refuses to rebuild over uncommitted edits or unexported commits there. A build is named by
the pin and a hash of the series (`cec1aaea-01284e96`) and installed as its own Maven version, so a
candidate never replaces the live build; `.deckmaster/forge-build` records what is installed. The engine
compiles against that version, refuses to start when it isn't the checkout's (`deckmaster doctor` shows
both), and every game record's `start` fact carries it as `forge`.

### Local card scripts

A card Forge lacks or gets wrong is written as an ordinary Forge card script, using only mechanics the
engine already has, in one patch of the series ("Add card scripts Forge lacks") under `cardsfolder`, where
Forge keeps its own. So every Forge built from the series has them: the engine, and the desktop app people
join tables with. The patch's message gives each card's provenance (the upstream script it was modelled on,
its Scryfall oracle id, the upstream commit checked).

Upstream wins. Bootstrap stops when the pin defines a card name the series adds: compare the two, check
upstream's with the same scenarios, then drop ours from the patch. Rules scenarios for the local cards are in
`tests/test_trek_cards.py`. Game records carry the cards the series adds (`local_cards`), and record headers and
reports show them.

[`agent/skills/forge-cards/SKILL.md`](../agent/skills/forge-cards/SKILL.md) owns the procedure for adding, checking
and retiring cards.

### Updating upstream support

Card support and the engine move together: a newer pin, never newer card data on an older engine.

1. Check what is missing: the exact card names against the installed pin and a specific upstream commit
   (including `cardsfolder/upcoming`). A file being present is not a passing rules test.
2. Change `FORGE_COMMIT` and run bootstrap. The candidate gets its own Maven version, so the live engine
   doesn't change while it is evaluated. A patch that no longer applies stops bootstrap in `git am`:
   resolve it there and export the series again. Drop a patch only when upstream now contains it.
3. Run the tests, a seeded baseline (manual decisions, a batch, forks, snapshot and restore) and
   `bench/fidelity.py ai` on the decks in use, then the rules scenarios for any newly supported cards.
4. Install only while the engine is idle, and keep the previous pin's build to roll back to if the
   baseline regresses.
