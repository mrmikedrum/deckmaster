// Each clip starts at a bridge snapshot and fires beats at virtual times.
// The description tells reviewers what happened in the game.
const { STATES } = require("./fixtures/states.js");
const { BOARDS } = require("./fixtures/boards.js");
const PLAYS = require("./fixtures/plays.js");
// The cast-and-target slice uses real envelopes from the protocol corpus.
const fs = require("fs"), path = require("path");
const CORPUS = path.join(__dirname, "../../tests/fixtures/protocol");
const envelope = f => JSON.parse(fs.readFileSync(path.join(CORPUS, f + ".json"), "utf8"));
const SLICE = ["023-play-monarch", "024-targets-monarch", "025-play-stack-targets-player", "026-play-monarch"].map(envelope);
function catalogFor(envelopes, known) {
  const read = f => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch (e) { return {}; } };
  known = known || Object.assign(read(path.join(__dirname, "../client/test/model/catalog.json")), read(path.join(__dirname, "../../.deckmaster/cache/cards/cards.json")));
  const names = new Set(envelopes.flatMap(e => [...e.view.players.flatMap(p => ["battlefield", "hand", "graveyard", "exile", "command"].flatMap(z => (p[z] || []).map(c => c.name))),
    ...(e.view.stack || []).map(s => s.source && s.source.name).filter(Boolean)]));
  return Object.fromEntries([...names].filter(n => known[n]).map(n => [n, known[n]]));
}

const H = require("./behaviour/harness.js");
// Attach the keywords that the engine normally sends with each card.
const keyworded = view => {
  const fill = c => { if (c && c.keywords == null) { const e = H.CARDS[c.name]; c.keywords = e ? (e.faces[0].keywords || []).slice() : []; } };
  view.players.forEach(p => ["battlefield", "command", "graveyard", "exile", "hand"].forEach(z => (p[z] || []).forEach(fill)));
  (view.stack || []).forEach(it => fill(it.source));
  return view;
};
const env = (st, v) => H.engineShape({ state: "playing", gen: 1, view: keyworded(H.clone(st.view)), decision: st.decision ? H.decision(st.view, H.clone(st.decision)) : null, pilots: {}, v, error: null });
function scripted(clip, start, beats) {
  const first = env(start, 1);
  beats = beats.map(({ state, ...beat }, i) => state ? { ...beat, push: env(state, i + 2) } : beat);
  const catalog = catalogFor([first, ...beats.flatMap(b => b.push ? [b.push] : [])], H.CARDS);
  return { ...clip, first, catalog, beats };
}

const tap = target => ({ tap: target });
const key = key => ({ key });
const board = (plate, name) => [tap({ plate }), { button: `See ${name}'s board` }];

const { MOMENTS, design, BATTLE } = require("./combat-stills.js");
const rankDeclaration = (name, start, declared, blocked) => ({
  name, manual: true, ms: 4000, about: "Attackers declared, then blockers enter their paths.",
  first: start,
  catalog: catalogFor([start, declared, blocked], design.catalog),
  beats: [
    { at: 400, label: "Attackers declared", push: { ...declared, v: start.v + 1 } },
    { at: 2000, label: "Blockers declared", push: { ...blocked, v: start.v + 2 } },
  ],
});

const largeMoments = ["my-three-defenders", "my-twelve", "sixteen-tokens"].map((key) => MOMENTS[key]);
const largeStart = MOMENTS["before-combat"].env;

// The fable combat focus (?combat=fable): declaring by tap and drag on its printed faces and nameplate tabs.
const face = (card, onto) => ({ gesture: { face: { card }, ...(onto ? { onto } : {}) } });
const tab = (plate) => ({ gesture: { face: { plate } } });
const moment = (key) => MOMENTS[key].env ?? MOMENTS[key].envs.at(-1);
const fable = (name, ms, about, start, beats) => {
  const first = { ...moment(start), v: 20 };
  let v = 20;
  const made = beats.map(([at, label, b]) => ({ at, label, ...(typeof b === "string" ? { push: { ...moment(b), v: ++v } } : b) }));
  return { name, manual: true, ms, about, first, catalog: catalogFor([first, ...made.flatMap((b) => (b.push ? [b.push] : []))], design.catalog), beats: made };
};
/** A battle clip: its first envelope, then beats of [at, label, an envelope | a gesture]. */
const battle = (name, ms, about, first, beats) => {
  const made = beats.map(([at, label, b]) => ({ at, label, ...(b.view ? { push: b } : b) }));
  return { name, manual: true, ms, about, first, catalog: catalogFor([first, ...made.flatMap((b) => (b.push ? [b.push] : []))], design.catalog), beats: made };
};
const press = (button) => ({ gesture: { button } });
const at = (key, v) => ({ ...moment(key), v });
const FABLE = [
  battle("battle-attack", 15400, "One combat in one focus: I pick four attackers at Marath and declare; the focus holds while Marath decides; two blockers walk out; I cast Snap from my hand on a blocker, it resolves; damage.", BATTLE.plan, [
    [700, "Meloku", face(1089)], [1250, "Master of Waves", face(1057)], [1800, "Faerie Mastermind", face(1027)], [2350, "Whirler Rogue", face(1090)],
    [3500, "Attack (4)", press("Attack (4)")], [3900, "Declared: waiting for Marath", BATTLE.wait],
    [5900, "Blockers declared", BATTLE.blocks],
    [7700, "Snap, from my hand", { gesture: { drag: { hand: 1004, dy: 320 } } }], [8100, "Choose its target", BATTLE.target],
    [9300, "Herd Baloth", face(1064)], [9700, "Snap on the stack", BATTLE.trick],
    [11500, "Resolve", press("Resolve")], [11900, "Herd Baloth returns to its owner's hand", BATTLE.resolved],
    [13200, "Pass", press("Pass")], [13600, "Combat damage", BATTLE.damage]]),
  battle("battle-walker", 9000, "I look at Atraxa's side, send two at her planeswalker and two at her, and declare; her block comes in and one mark lands on the planeswalker.", BATTLE.plan, [
    [700, "Atraxa's side", tab("Atraxa")], [1700, "Tezzeret", face(1073)], [2300, "Meloku", face(1089)], [2850, "Faerie Mastermind", face(1027)],
    [3700, "Atraxa herself", tab("Atraxa")], [4300, "Master of Waves", face(1057)], [4850, "Whirler Rogue", face(1090)],
    [5800, "Attack (4)", press("Attack (4)")], [6200, "Declared", { ...MOMENTS["walker-2-wait"].envs[1], v: 21 }],
    [7600, "Atraxa blocks", { ...MOMENTS["walker-3-blocks"].envs[2], v: 22 }]]),
  battle("battle-attacked", 9800, "Atraxa attacks me with six; I block in the focus, a double block on Atraxa among them; the blocks are declared; damage.", { ...moment("before-combat"), v: 20 }, [
    [500, "Atraxa attacks", at("attacked-by-six", 21)], [2200, "My block decision", at("declare-blocks", 22)],
    [3000, "Master of Waves", face(1057)], [3500, "on Atraxa", face(1019)], [4300, "Mulldrifter", face(1141)], [4800, "on Atraxa too", face(1019)],
    [5700, "Meloku onto Steel Overseer", face(1089, { card: 1041 })],
    [6900, "Block (3)", press("Block (3)")], [7300, "Blocks declared", at("double-block", 23)]]),
  battle("battle-opponents", 6400, "Marath attacks Dack: I watch it sideways, Dack's blocks come in, and I respond with Snap.", { ...moment("before-combat"), v: 20 }, [
    [500, "Marath attacks Dack", at("opponents-attack", 21)], [2400, "Dack blocks", at("opponents-duels", 22)],
    [4300, "Snap on Marath", { ...MOMENTS["opponents-trick"].envs[2], v: 23 }]]),
  fable("battle-tabs", 6400, "I attack three opponents with four each: each nameplate is a tab with its fight's total; a tap switches.", "before-combat", [
    [400, "Attackers declared", "my-three-defenders"], [2000, "Atraxa's tab", tab("Atraxa")], [3500, "Dack's tab", tab("Dack")], [5000, "Marath's tab", tab("Marath")]]),
];

module.exports = [
  ...FABLE,
  { name: "ranks-large", manual: true, ms: 7500, about: "Three wide combats at the iPad viewport.",
    first: largeStart,
    catalog: catalogFor([largeStart, ...largeMoments.map((m) => m.env)], design.catalog),
    beats: largeMoments.map((m, i) => ({ at: 450 + 2350 * i, label: m.what, push: { ...m.env, v: largeStart.v + i + 1 } })),
  },
  rankDeclaration("ranks-declare", MOMENTS["before-combat"].env, MOMENTS["attacked-by-six"].env, MOMENTS["blocks-declared"].env),
  rankDeclaration("ranks-opponents", MOMENTS["before-combat"].env, MOMENTS["opponents-attack"].env, MOMENTS["opponents-duels"].env),
  scripted({ name: "game", ms: 1500 * BOARDS.length + 4200, audit: true,
    about: "One game from turn 2 to turn 15: every seat's board grows a turn-step at a time. Then I lean in on Marath's crowded side, tap his biggest pile to look through it, and close it." },
    BOARDS[0], [
      ...BOARDS.slice(1).map((state, i) => ({ at: 1500 * (i + 1), label: `turn ${state.turn}`, state })),
      { at: 1500 * BOARDS.length, label: "lean in on Marath", gesture: board("ana", "Marath"), audit: false },
      { at: 1500 * BOARDS.length + 1400, label: "tap Marath's biggest pile", gesture: tap({ pile: "ana" }), audit: false },
      { at: 1500 * BOARDS.length + 2800, label: "close it", gesture: [key("Escape"), key("Escape")] },
    ]),
  scripted({ name: "turns", ms: 6000, audit: true, about: "The turn passes from me to Atraxa, then to Dack who casts a spell, then back to me." },
    STATES.main, [
      { at: 300, label: "Atraxa's turn begins", state: STATES.theirs },
      { at: 2300, label: "Dack's turn: Dack casts Swords to Plowshares on my Meloku", state: STATES.threat },
      { at: 4300, label: "back to my main phase", state: STATES.main },
    ]),
  scripted({ name: "lean", ms: 5000, audit: true, about: "I look at Atraxa's side, go back to the table, then look at Dack's side." },
    STATES.main, [
      { at: 300, label: "lean in on Atraxa", gesture: board("bo", "Atraxa"), audit: false },
      { at: 2000, label: "back to the table", gesture: key("Escape") },
      { at: 3400, label: "lean in on Dack", gesture: board("cy", "Dack"), audit: false },
    ]),
  { name: "slice", first: SLICE[0], catalog: catalogFor(SLICE), ms: 6500,
    about: "On turn 1 I drag Lightning Bolt up from my hand and pick its target. The Bolt goes on the stack and resolves.",
    beats: [
      { at: 300, label: "I drag Lightning Bolt up from my hand", gesture: { drag: { hand: 822, dy: 160 } } },
      { at: 1000, label: "Forge asks for the Bolt's target", push: SLICE[1] },
      { at: 2000, label: "I tap Princess's plate", gesture: tap({ plate: "cy" }) },
      { at: 2600, label: "the Bolt goes on the stack at Princess", push: SLICE[2] },
      { at: 4400, label: "the Bolt resolves", push: SLICE[3] },
    ] },
  scripted({ name: "cast", manual: true, ms: 4500, about: "I cast Snap at Marath's Herd Baloth. It resolves and the Baloth returns to Marath's hand." },
    STATES.cast, [
      { at: 300, label: "Snap goes on the stack", state: STATES.cast.steps[0] },
      { at: 2300, label: "Snap resolves; Herd Baloth leaves", state: STATES.cast.steps[1] },
    ]),
  ...[["creature", "On turn 9 I cast Mulldrifter from my hand: it goes on the stack, resolves onto my side, and I draw two cards.", ["Mulldrifter goes on the stack", "Mulldrifter resolves; I draw two"]],
    ["counter", "Dack casts Swords to Plowshares at my Meloku; I answer with Arcane Denial at the Swords; Denial resolves, countering it, and both spells go to their owners' graveyards.", ["Dack casts Swords to Plowshares at Meloku", "I cast Arcane Denial at the Swords", "Denial resolves: both spells to the graveyard"]],
    ["tokens", "Marath activates his commander; the ability resolves and he gets an Elemental and four more Beasts, joining the tokens he already has.", ["Marath's ability goes on the stack", "it resolves: an Elemental and four Beasts arrive"]],
    ["combat", "Marath attacks me with Marath, Herd Baloth and a Beast; I block the Baloth with Master of Waves and the Beast with Meloku; damage: my Master of Waves and his Beast die, Marath hits me; combat ends.", ["Marath declares three attackers at me", "I declare two blockers", "combat damage: Master of Waves and the Beast die", "combat ends"]],
    ["wipe", "Dack casts Sunfall: it goes on the stack, then resolves, exiling every creature on the table; Dack gets an Incubator token.", ["Dack casts Sunfall", "Sunfall resolves: every creature is exiled"]],
  ].map(([name, about, labels]) => scripted({ name, ms: 2000 * labels.length + 1800, about, audit: true },
    PLAYS[name].first, PLAYS[name].steps.map((state, i) => ({ at: 300 + 2000 * i, label: labels[i], state })))),
  scripted({ name: "stack", ms: 6200, audit: true,
    about: "Dack casts Swords to Plowshares at my Meloku. I set the stack aside, then bring it back." },
    PLAYS.counter.first, [
      { at: 300, label: "Dack casts Swords to Plowshares at Meloku", state: PLAYS.counter.steps[0] },
      { at: 2500, label: "I tap the table: the stack steps aside", gesture: tap({ open: true }) },
      { at: 4300, label: "I tap the small stack: it comes back", gesture: tap({ stack: PLAYS.counter.steps[0].view.stack[0].source.id }) },
    ]),
  scripted({ name: "focus", ms: 4200, about: "I look at two cards in my hand, put it back, then tap Atraxa's nameplate." },
    BOARDS[1], [
      { at: 300, label: "I tap Snap in my hand", gesture: tap({ hand: 1004 }) },
      { at: 1300, label: "I tap Arcane Denial", gesture: tap({ hand: 1005 }) },
      { at: 2300, label: "I put the hand back", gesture: key("Escape") },
      { at: 3000, label: "I tap Atraxa's nameplate", gesture: tap({ plate: "bo" }) },
    ]),
];

if (require.main === module) module.exports.forEach(c => console.log(`${c.name}${c.manual ? " (by name only)" : ""}: ${c.about}`));
