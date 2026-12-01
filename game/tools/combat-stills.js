// Stills of table moments on the design pass's tables (tests/fixtures/boards/design-pass.json), for judging by eye: the
// table at rest (turns 4, 9 and 15), the stack at rest, the battle focus, combat on the table, a seat leaving.
// Each moment is its envelopes on the scripted transport, then the taps and keys it names, then a screenshot once the
// table is settled.
//   npm run build && node tools/combat-stills.js <outdir> [only,names] [--audit] [--viewport WxH]
const fs = require("fs"), path = require("path");
const { chromium } = require("playwright");
const { TRACK, AUDIT } = require("./scene-audit.js");
const { serve } = require("./serve.js");
const { locate } = require("./behaviour/locate.js");

const design = JSON.parse(fs.readFileSync(path.join(__dirname, "../../tests/fixtures/boards/design-pass.json"), "utf8"));
const clone = (v) => JSON.parse(JSON.stringify(v));
const stage = (turn) => clone(design.stages.find((s) => s.turn === turn).envelope);
const base = () => stage(15);

// Atraxa's six (Atraxa, Steel Overseer, Chrome Host Seedshark, Tekuthal, Brimaz, Phyrexian Metamorph), and my blockers.
const ATRAXA6 = [1019, 1041, 1117, 1169, 1221, 1072];
const BLOCKS4 = [[1057, 1041], [1141, 1117], [1089, 1019], [1027, 1221]];
const MINE = [1010, 1027, 1057, 1089, 1090, 1141, 1142];

/** The turn-15 table in a combat: `active` attacks with `attackers` ([id, defender]), `blockers` ([blocker, attacker]). */
function fight({ active, attackers, blockers = [], phase = "COMBAT_DECLARE_BLOCKERS", priority = "You", tap = true, decision = null, edit }) {
  const e = base();
  e.v = 20;
  const seat = (n) => e.view.players.find((p) => p.name === n);
  const card = (id) => e.view.players.flatMap((p) => p.battlefield).find((c) => c.id === id);
  if (tap) for (const [id] of attackers) if (!/Vigilance/.test(card(id).text || "")) card(id).tapped = true;
  e.view = { ...e.view, active, priority, phase, combat: {
    ordinal: 1,
    blocksDeclared: phase === "COMBAT_DECLARE_BLOCKERS" && decision?.kind !== "block",
    // Forge's verdict per attacker, as the engine sends it
    attackers: attackers.map(([id, defender]) => ({ id, defender, blocked: blockers.some(([, a]) => a === id) })),
    blockers: blockers.map(([id, blocking]) => ({ id, blocking })),
    damage: [],
  } };
  if (decision) e.decision = { gen: 1, turn: `T15 ${phase.toLowerCase()}`, repeat: false, mine: active === "You", ...decision };
  if (edit) edit(e, seat, card);
  return e;
}

/** My block decision against `attackers`: every untapped creature of mine may block each. */
function blockDecision(attackers) {
  const refs = [];
  for (const m of MINE) for (const [a] of attackers) refs.push({ card: m, blocks: a });
  return { id: 7, kind: "block", prompt: "Declare blockers", options: refs.map(() => "block"), refs, min: 0, max: refs.length };
}
/** My attack decision: each untapped creature of mine at each opponent. */
function attackDecision(walkers = []) {
  const refs = [];
  for (const m of MINE) for (const to of ["Marath", "Atraxa", "Dack", ...walkers]) refs.push({ card: m, to });
  return { id: 8, kind: "attack", prompt: "Declare attackers", options: refs.map(() => "attack"), refs, min: 0, max: refs.length };
}

const atraxa6 = ATRAXA6.map((id) => [id, "You"]);

/** Combat damage on the owner's fight: Tekuthal's 3 dealt to me, Master of Waves dead under Steel Overseer. */
const dealt = (v, phase, combat = true) => {
  const e = fight({ active: "Atraxa", attackers: atraxa6, blockers: BLOCKS4, priority: "Atraxa", phase });
  const me = e.view.players.find((p) => p.name === "You");
  me.life = 23;
  const i = me.battlefield.findIndex((c) => c.id === 1057);
  me.graveyard = [...(me.graveyard || []), me.battlefield[i]];
  me.battlefield.splice(i, 1);
  e.view.combat = combat ? { ...e.view.combat, blockers: e.view.combat.blockers.filter((b) => b.id !== 1057) } : null;
  // the engine's combat damage facts (Steel Overseer stays blocked by Forge's verdict though its blocker died)
  if (combat) e.view.combat.damage = [{ source: 1169, target: "You", defender: "You", amount: 3 }, { source: 1041, target: 1057, defender: "You", amount: 6 }];
  e.v = v;
  return e;
};
const rest = (v) => Object.assign(base(), { v });
const at = (turn, v) => Object.assign(stage(turn), { v });

/** The turn-15 table with spells on the stack (top first): Dack's Swords on Herd Baloth, Marath's Chaos Warp on
 *  Wispweaver Angel, my Arcane Denial on the Chaos Warp. */
function withStack(v) {
  const e = rest(v);
  const spell = (id, name, who, type, targets) => ({ id, source: { id, name, owner: who, controller: who, type, zone: "stack" }, controller: who, spell: true, text: name, targets });
  e.view = { ...e.view, active: "Dack", priority: "You", phase: "MAIN1", stack: [spell(9003, "Arcane Denial", "You", "Instant", [9002]), spell(9002, "Chaos Warp", "Marath", "Instant", [1129]), spell(9001, "Swords to Plowshares", "Dack", "Instant", [1064])] };
  return e;
}

/** The turn-15 table after players have lost: Forge lists only players still in the game; their room goes to the rest. */
function gone(v, names) {
  const e = rest(v);
  e.view = { ...e.view, players: e.view.players.filter((p) => !names.includes(p.name)) };
  return e;
}

/** The turn-15 table with my side changed by `edit(me, all)`: my battlefield, and every card on the table to copy from. */
function mySide(v, edit) {
  const e = rest(v);
  const me = e.view.players.find((p) => p.name === "You");
  edit(me, e.view.players.flatMap((p) => p.battlefield));
  return e;
}
let nextId = 5000;
/** `n` copies of a card, mine, with fresh ids. */
const copies = (c, n, o = {}) => Array.from({ length: n }, () => ({ ...c, id: nextId++, owner: "You", controller: "You", ...o }));

/** My crowded side: twenty more Illusions (six spent), a dozen more Elementals, twelve more Islands, Thopters. */
const crowdedSide = (v) =>
  mySide(v, (me) => {
    const find = (n) => me.battlefield.find((c) => c.name === n);
    me.battlefield.push(...copies(find("Illusion"), 14), ...copies(find("Illusion"), 6, { tapped: true }), ...copies(find("Elemental (Waves)"), 12), ...copies(find("Island"), 12), ...copies(find("Thopter"), 6));
  });

/** A token-heavy table: Marath's Beasts made twelve (four tapped), Atraxa's Thopters eleven, and on my side twenty
 *  Illusions (six tapped), with twelve Incubators of mine lying among my works (three tapped). */
const tokenHeavy = (v) => {
  const e = rest(v);
  const seat = (n) => e.view.players.find((p) => p.name === n);
  const all = e.view.players.flatMap((p) => p.battlefield), tok = (n, tapped = false) => all.find((c) => c.name === n && !!c.tapped === tapped) ?? { ...all.find((c) => c.name === n), tapped };
  const give = (who, n, k, tapped = false) => seat(who).battlefield.push(...copies(tok(n, tapped), k, { owner: who, controller: who, tapped }));
  give("Marath", "Beast", 1);
  give("Marath", "Beast", 2, true);
  give("Atraxa", "Thopter", 3);
  give("You", "Illusion", 9);
  give("You", "Illusion", 4, true);
  // (My works leave, so my Incubators lie as a pile of their own.)
  const me = seat("You");
  me.battlefield = me.battlefield.filter((c) => /Land|Creature/.test(c.type) || ["Sol Ring", "Arcane Signet"].includes(c.name));
  give("You", "Incubator", 9);
  give("You", "Incubator", 3, true);
  return e;
};

/** My side as piles of copies, one pile per count, to read each die at each count: my lands, and the table's tokens
 *  borrowed in the numbers asked for. */
const dicePiles = (v, counts, lying = 0) =>
  mySide(v, (me, all) => {
    const kinds = ["Illusion", "Elemental (Waves)", "Thopter", "Beast", "Elemental (Marath)", "Cat Beast", "Construct", "Spirit"];
    const one = (n) => all.find((c) => c.name === n && !c.tapped);
    me.battlefield = [...me.battlefield.filter((c) => /Land/.test(c.type)), ...counts.flatMap((k, i) => copies(one(kinds[i]), k, { tapped: false })), ...(lying ? copies(one("Incubator"), lying) : [])];
  });

/** Chaos Warp targets one member of the lying Incubator pile while the stack has focus. */
function diceFocus(v) {
  const e = dicePiles(v, [24, 37, 99, 104], 24);
  const target = e.view.players.find((p) => p.name === "You").battlefield.find((c) => c.name === "Incubator");
  const warp = withStack(v).view.stack.find((s) => s.source.name === "Chaos Warp");
  Object.assign(e.view, { active: "Marath", priority: "You", stack: [{ ...warp, targets: [target.id] }] });
  return e;
}

/** A creature-light side: my lands, two Thopters, and the artifacts and enchantments that run the deck (borrowed from
 *  the table: taxes, locks, an engine, a planeswalker). */
const lightSide = (v) =>
  mySide(v, (me, all) => {
    const take = (n) => copies(all.find((c) => c.name === n), 1);
    const lands = me.battlefield.filter((c) => /Land/.test(c.type));
    const rocks = me.battlefield.filter((c) => ["Sol Ring", "Arcane Signet"].includes(c.name));
    me.battlefield = [...lands, ...rocks, ...me.battlefield.filter((c) => c.name === "Thopter"), ...["Smothering Tithe", "Rule of Law", "Thorn of Amethyst", "Cursed Totem", "Paladin Class", "Tezzeret, Cruel Captain", "Throne of Geth", "Felidar Retreat"].flatMap(take)];
  });

/** My main phase: plays light up, among them lands and rocks inside my mana pile and a work inside my works pile. */
const usable = (v) => {
  const e = rest(v);
  const me = e.view.players.find((p) => p.name === "You");
  const id = (n) => [...me.battlefield, ...me.hand, ...me.command].find((c) => c.name === n).id;
  const plays = [["Island (land)", "Island"], ["Snap", "Snap"], ["Otawara, Soaring City: channel", "Otawara, Soaring City"], ["Thespian's Stage: copy a land", "Thespian's Stage"], ["Springleaf Drum: tap a creature", "Springleaf Drum"], ["Insight Engine: put a charge counter", "Insight Engine"], ["Meloku the Clouded Mirror: make an Illusion", "Meloku the Clouded Mirror"]];
  e.decision = { gen: 1, id: 9, turn: "T15 main1", repeat: false, mine: true, kind: "play", prompt: "", options: ["Pass", ...plays.map(([o]) => o)], refs: [{}, ...plays.map(([, n]) => ({ card: id(n) }))], min: 1, max: 1 };
  return e;
};


/** A decision of mine on the turn-15 table (or `turn`'s): `kind`, its options as [label, card]. */
const decide = (v, kind, prompt, opts, o = {}) => {
  const e = o.turn ? at(o.turn, v) : rest(v);
  if (o.edit) o.edit(e);
  e.decision = { gen: 1, id: 11, turn: `T${o.turn ?? 15} main1`, repeat: !!o.repeat, mine: true, kind, prompt, options: opts.map(([l]) => l), refs: opts.map(([, card]) => (card === null ? {} : { card })), min: o.min ?? 1, max: o.max ?? 1 };
  return e;
};
/** My plays at turn 9: the land in hand, Snap, and abilities of permanents, some inside piles (an Illusion, a Thopter). */
const usable9 = (v) => {
  const plays = [["Island (land)", 1003], ["Snap", 1004], ["Otawara, Soaring City: channel", 1054], ["Springleaf Drum: tap a creature", 1029], ["Insight Engine: put a charge counter", 1091], ["Meloku the Clouded Mirror: make an Illusion", 1089], ["Thopter: sacrifice", 1094], ["Illusion: sacrifice", 1092]];
  return decide(v, "play", "", [["Pass", null], ...plays], { turn: 9 });
};
/** Paying {1}{U} for Snap: my untapped lands and rocks, the Islands in their block among them. */
const PAY = [[1001, "Island (U)"], [1055, "Island (U)"], [1086, "Island (U)"], [1191, "Island (U)"], [1193, "Island (U)"], [1025, "Mystic Sanctuary (U)"], [1054, "Otawara, Soaring City (U)"], [1087, "Minamo, School at Water's Edge (U)"], [1139, "Vesuva (C)"], [1056, "Arcane Signet (U)"], [1088, "Fellwar Stone (U)"], [1140, "Everflowing Chalice (C)"]];
/** The turn-15 table after a sweep of my tokens: my field has free places again, my mana still piles. */
const swept = (e) => {
  const me = e.view.players.find((p) => p.name === "You");
  me.battlefield = me.battlefield.filter((c) => !c.token);
  return e;
};
const payment = (v, edit = swept) => decide(v, "pay", "Choose mana to pay {1}{U} for Snap", PAY.map(([id, l]) => [l, id]), { min: 0, max: 2, repeat: true, edit });
/** Snap's target: any of Marath's creatures, the Beasts, Elementals and Cat Beasts in their stacks among them. */
const target = (v) => {
  const m = base().view.players.find((p) => p.name === "Marath").battlefield.filter((c) => /Creature/.test(c.type));
  return decide(v, "targets", "target for Return target creature to its owner's hand. Untap up to two lands.", m.map((c) => [c.name, c.id]));
};
/** Dack's Swords to Plowshares on the stack, aimed at my Meloku; I may respond. */
/** The turn-15 table at rest in `who`'s first main phase, priority theirs. */
const mainOf = (v, who) => {
  const e = rest(v);
  e.view = { ...e.view, active: who, priority: who, phase: "MAIN1" };
  return e;
};
const swords = (v) => {
  const e = decide(v, "play", "", [["Pass", null], ["Snap", 1004], ["Arcane Denial", 1005]]);
  e.view = { ...e.view, active: "Dack", priority: "You", phase: "MAIN1", stack: [{ id: 9001, source: { id: 9001, name: "Swords to Plowshares", owner: "Dack", controller: "Dack", type: "Instant", zone: "stack" }, controller: "Dack", spell: true, text: "Swords to Plowshares", targets: [1089] }] };
  return e;
};
/** A creature enters: Dack's second Wispweaver Angel lands on Dack's side. */
const enters = (v) => {
  const e = rest(v);
  const dack = e.view.players.find((p) => p.name === "Dack");
  dack.battlefield.push({ ...dack.battlefield.find((c) => c.id === 1129), id: 9100 });
  return e;
};

/**
 * The turn-4 table as cards are played one after another, each seat in turn (playtest item 8: the table holds still): a
 * spell on the stack (held up as the focus), then on the battlefield; a land straight onto it. Cards come from each
 * seat's turn-9 battlefield, a nonland then a land. `n`: how many plays.
 */
function plays(n, v = 30) {
  const e4 = stage(4), e9 = stage(9), out = [], seats = e4.view.players.map((p) => p.name), used = new Set();
  for (let k = 0; out.length < n && k < 12; k++)
    for (const name of seats) {
      if (out.length >= n) break;
      const have = new Set(e4.view.players.find((p) => p.name === name).battlefield.map((c) => c.id));
      const add = e9.view.players.find((p) => p.name === name).battlefield.filter((c) => !have.has(c.id) && !used.has(c.id) && !c.token);
      const c = add.filter((x) => (k % 2 ? /Land/.test(x.type) : !/Land/.test(x.type)))[0] ?? add[0];
      if (c) {
        used.add(c.id);
        out.push({ name, c });
      }
    }
  const steps = [];
  const cur = clone(e4);
  cur.view = { ...cur.view, active: "You", priority: "You", phase: "MAIN1" };
  for (const { name, c } of out) {
    if (!/Land/.test(c.type)) {
      cur.view.stack = [{ id: 90000 + c.id, source: { ...c, zone: "stack" }, controller: name, spell: true, text: c.name, targets: [] }];
      steps.push({ what: `${name} casts ${c.name}`, env: Object.assign(clone(cur), { v: v++ }) });
    }
    cur.view.stack = [];
    cur.view.players.find((p) => p.name === name).battlefield.push(c);
    steps.push({ what: `${c.name} enters (${name})`, env: Object.assign(clone(cur), { v: v++ }) });
  }
  return steps;
}

/** A land-heavy table: turn 15 with Atraxa down to her commander, her works and her lands (one standing row: room for
 *  a row of lands of their own), and fifteen more distinct lands of mine. */
function landHeavy(v) {
  const e = rest(v);
  const atraxa = e.view.players.find((p) => p.name === "Atraxa");
  atraxa.battlefield = atraxa.battlefield.filter((c) => !/Creature/.test(c.type) || c.commander);
  const me = e.view.players.find((p) => p.name === "You");
  const names = ["Watery Grave", "Breeding Pool", "Overgrown Tomb", "Temple Garden", "Command Tower", "Cavern of Souls", "Ancient Tomb", "Polluted Delta", "Seat of the Synod", "Hallowed Fountain", "Godless Shrine", "Sacred Foundry", "Stomping Ground", "Great Hall of the Citadel", "Thespian's Stage"];
  const all = e.view.players.flatMap((p) => p.battlefield);
  for (const n of names) {
    const c = all.find((x) => x.name === n);
    if (c) me.battlefield.push({ ...c, id: nextId++, owner: "You", controller: "You" });
  }
  return e;
}

/** My first main phase on turn 4, my commander castable from the command zone (Princess Yue). */
const myCommanderCastable = (v) => {
  const e = at(4, v);
  const yue = e.view.players.find((p) => p.name === "You").command[0];
  e.decision = { gen: 1, id: 12, turn: "T4 main1", repeat: false, mine: true, kind: "play", prompt: "", options: ["Pass", `${yue.name} (commander)`], refs: [{}, { card: yue.id, spell: true }], min: 1, max: 1 };
  return e;
};

/** My crowded side, a ready Illusion of mine in the pile of them (the pile a tap opens). */
const CROWDED = crowdedSide(19);
const myIllusion = CROWDED.view.players.find((p) => p.name === "You").battlefield.find((c) => c.name === "Illusion" && !c.tapped).id;
/** My crowded side, a target to choose among my creatures: every Illusion and Elemental of mine, inside their piles. */
const crowdedTarget = (v) => {
  const mine = CROWDED.view.players.find((p) => p.name === "You").battlefield.filter((c) => /Creature/.test(c.type));
  return decide(v, "targets", "target for Return target creature to its owner's hand.", mine.map((c) => [`${c.name} (${c.id})`, c.id]), { edit: (e) => (e.view.players = clone(CROWDED.view.players)) });
};

// ---- The battle focus through one combat: my attack on Marath, with a trick ------------------------------------------
const MY4 = [[1089, "Marath"], [1057, "Marath"], [1027, "Marath"], [1090, "Marath"]];
const MARATH_BLOCKS = [[1064, 1089], [1066, 1057]];
const TEZZERET = 1073;
/** A play decision of mine: pass, or the named cards of my hand. */
const playDecision = (id, cards) => ({ id, kind: "play", prompt: "", options: ["Pass", ...cards.map(([n]) => n)], refs: [{}, ...cards.map(([, card]) => ({ card }))], min: 1, max: 1, mine: true });
/** Snap leaves my hand for the stack, aimed at `target`. */
const snapOnStack = (e, target) => {
  const me = e.view.players.find((p) => p.name === "You"), snap = me.hand.find((c) => c.id === 1004);
  me.hand = me.hand.filter((c) => c.id !== 1004);
  e.view.stack = [{ id: 9004, source: { ...snap, zone: "stack" }, controller: "You", spell: true, text: "Snap", targets: [target] }];
};
/** Snap has resolved: it is in my graveyard and `target` has gone back to its owner's hand. */
const snapped = (e, target) => {
  const me = e.view.players.find((p) => p.name === "You"), snap = me.hand.find((c) => c.id === 1004);
  me.hand = me.hand.filter((c) => c.id !== 1004);
  me.graveyard = [...(me.graveyard || []), snap];
  for (const p of e.view.players) p.battlefield = p.battlefield.filter((c) => c.id !== target);
  e.view.combat.blockers = e.view.combat.blockers.filter((b) => b.id !== target);
};
const battle = (v, o) => Object.assign(fight({ active: "You", attackers: MY4, ...o }), { v });
const BATTLE = {
  plan: battle(20, { attackers: [], phase: "COMBAT_DECLARE_ATTACKERS", tap: false, decision: attackDecision([TEZZERET]) }),
  wait: battle(21, { phase: "COMBAT_DECLARE_ATTACKERS", priority: "Marath" }),
  blocks: battle(22, { blockers: MARATH_BLOCKS, decision: playDecision(31, [["Snap", 1004]]) }),
  target: battle(23, { blockers: MARATH_BLOCKS, decision: { id: 32, kind: "targets", prompt: "target for Return target creature to its owner's hand. Untap up to two lands.", options: ["Herd Baloth", "Beast", "Marath, Will of the Wild"], refs: [{ card: 1064 }, { card: 1066 }, { card: 1015 }], min: 1, max: 1, mine: true } }),
  trick: battle(24, { blockers: MARATH_BLOCKS, decision: playDecision(33, []), edit: (e) => snapOnStack(e, 1064) }),
  resolved: battle(25, { blockers: MARATH_BLOCKS, decision: playDecision(34, []), edit: (e) => snapped(e, 1064) }),
  damage: battle(26, {
    blockers: MARATH_BLOCKS, phase: "COMBAT_DAMAGE", priority: "Marath",
    edit: (e, seat, card) => {
      snapped(e, 1064);
      const me = seat("You"), waves = card(1057);
      seat("Marath").life -= 4;
      me.graveyard = [...me.graveyard, waves];
      me.battlefield = me.battlefield.filter((c) => c.id !== 1057);
      e.view.combat.damage = [
        { source: 1027, target: "Marath", defender: "Marath", amount: 2 },
        { source: 1090, target: "Marath", defender: "Marath", amount: 2 },
        { source: 1057, target: 1066, defender: "Marath", amount: 2 },
        { source: 1066, target: 1057, defender: null, amount: 4 },
      ];
    },
  }),
};
const WALKER_ATTACK = [[1089, TEZZERET], [1027, TEZZERET], [1057, "Atraxa"], [1090, "Atraxa"]];
const BATTLE_MOMENTS = {
  "battle-1-plan": { what: "I may attack: my creatures below, Marath's untapped creatures above; nothing picked yet", env: BATTLE.plan },
  "declare-crowd": {
    what: "Fifteen creatures can attack, including a heap of Illusions lit on the table",
    env: (() => {
      const e = clone(BATTLE.plan);
      const me = e.view.players.find((p) => p.name === "You");
      const illusion = me.battlefield.find((c) => c.name === "Illusion" && !c.tapped);
      const aims = e.decision.refs.filter((r) => r.card === 1089);
      for (let i = 0; i < 8; i++) {
        const id = 91000 + i;
        me.battlefield.push({ ...illusion, id });
        e.decision.refs.push(...aims.map((r) => ({ ...r, card: id })));
      }
      e.decision.options = e.decision.refs.map(() => "attack");
      e.decision.max = e.decision.refs.length;
      return e;
    })(),
  },
  "battle-percentile": {
    what: "A group of 24 Beasts in the focus reads as 20 and 4 on the board's percentile dice",
    env: battle(20, {
      attackers: [], phase: "COMBAT_DECLARE_ATTACKERS", tap: false, decision: attackDecision([TEZZERET]),
      edit: (_e, seat) => {
        const marath = seat("Marath");
        const beast = marath.battlefield.find((c) => c.name === "Beast" && !c.tapped);
        marath.battlefield = marath.battlefield.filter((c) => c.name !== "Beast" || c.tapped);
        for (let i = 0; i < 24; i++) marath.battlefield.push({ ...beast, id: 90000 + i });
      },
    }),
  },
  "battle-2-declare": { what: "Four of mine picked at Marath: each steps up and raises its mark", env: BATTLE.plan, acts: [{ card: 1089 }, { card: 1057 }, { card: 1027 }, { card: 1090 }] },
  "battle-3-wait": { what: "Declared, waiting for Marath: the focus holds the attack", envs: [BATTLE.plan, BATTLE.wait] },
  "battle-4-blocks": { what: "Marath's blocks are in and I have priority: two blockers have walked out to face my attackers", envs: [BATTLE.plan, BATTLE.wait, BATTLE.blocks] },
  "battle-5-target": { what: "Snap, cast from my hand: its target is chosen on the faces in the fight", envs: [BATTLE.plan, BATTLE.wait, BATTLE.blocks, BATTLE.target] },
  "battle-6-trick": { what: "Snap on the stack, in the focus's wing, its thread on Herd Baloth", envs: [BATTLE.plan, BATTLE.wait, BATTLE.blocks, BATTLE.target, BATTLE.trick] },
  "battle-7-resolved": { what: "Snap resolved: Herd Baloth is gone from where it stood; Meloku stays blocked", envs: [BATTLE.plan, BATTLE.wait, BATTLE.blocks, BATTLE.target, BATTLE.trick, BATTLE.resolved] },
  "battle-8-damage": { what: "Damage: 4 to Marath, Master of Waves died to the Beast", envs: [BATTLE.plan, BATTLE.wait, BATTLE.blocks, BATTLE.target, BATTLE.trick, BATTLE.resolved, BATTLE.damage] },
  "battle-stats": {
    what: "The Beast's P/T is raised with 2 damage dealt to it; Whirler Rogue's P/T is lowered",
    envs: [BATTLE.plan, BATTLE.wait, BATTLE.blocks, BATTLE.resolved, (() => {
      const e = clone(BATTLE.damage);
      const cards = e.view.players.flatMap((p) => p.battlefield);
      Object.assign(cards.find((c) => c.id === 1066), { power: 5, toughness: 5 });
      Object.assign(cards.find((c) => c.id === 1090), { power: 1, toughness: 1 });
      return e;
    })()],
  },
  "walker-1-declare": {
    what: "Atraxa's page: two of mine sent at her planeswalker Tezzeret, two at Atraxa herself",
    env: BATTLE.plan, acts: [{ card: 1089 }, { card: TEZZERET }, { card: 1027 }, { card: TEZZERET }, { card: 1057 }, { plate: "Atraxa" }, { card: 1090 }, { plate: "Atraxa" }],
  },
  "walker-2-wait": { what: "Declared at Atraxa and Tezzeret: each mark at the planeswalker carries its portrait", envs: [BATTLE.plan, battle(21, { attackers: WALKER_ATTACK, phase: "COMBAT_DECLARE_ATTACKERS", priority: "Atraxa" })] },
  "walker-3-blocks": {
    what: "Atraxa blocks Meloku with Brimaz: Faerie Mastermind's mark lands on Tezzeret, two go through to Atraxa",
    envs: [BATTLE.plan, battle(21, { attackers: WALKER_ATTACK, phase: "COMBAT_DECLARE_ATTACKERS", priority: "Atraxa" }), battle(22, { attackers: WALKER_ATTACK, blockers: [[1221, 1089]], decision: playDecision(31, [["Snap", 1004]]) })],
  },
  "double-1-blocks": {
    what: "Marath blocks Meloku with two: the mark forks to both",
    envs: [BATTLE.plan, BATTLE.wait, battle(22, { blockers: [[1064, 1089], [1066, 1089], [1035, 1057]], decision: playDecision(31, [["Snap", 1004]]) })],
  },
  "opponents-trick": {
    what: "Marath attacks Dack, Dack blocks two: I respond with Snap on Marath, the focus still up",
    envs: [
      rest(19),
      fight({ active: "Marath", attackers: [[1015, "Dack"], [1064, "Dack"], [1105, "Dack"], [1157, "Dack"]], phase: "COMBAT_DECLARE_ATTACKERS", priority: "Marath" }),
      Object.assign(fight({ active: "Marath", attackers: [[1015, "Dack"], [1064, "Dack"], [1105, "Dack"], [1157, "Dack"]], blockers: [[1024, 1015], [1129, 1064]], decision: playDecision(41, []), edit: (e) => snapOnStack(e, 1015) }), { v: 21 }),
    ],
  },
  "attacked-trick": {
    what: "Atraxa attacks me, my blocks are in: Snap on Steel Overseer on the stack",
    envs: [
      rest(19),
      fight({ active: "Atraxa", attackers: ATRAXA6.map((id) => [id, "You"]), priority: "Atraxa" }),
      Object.assign(fight({ active: "Atraxa", attackers: ATRAXA6.map((id) => [id, "You"]), blockers: BLOCKS4, decision: playDecision(42, []), edit: (e) => snapOnStack(e, 1041) }), { v: 21 }),
    ],
  },
};

const MARATH4 = [[1015, "Dack"], [1064, "Dack"], [1105, "Dack"], [1157, "Dack"]];
const MY_TWELVE = [1010, 1027, 1057, 1089, 1090, 1092, 1093, 1094, 1095, 1141, 1194, 1195];
const MARATH_TOKENS = base().view.players.find((p) => p.name === "Marath").battlefield
  .filter((c) => c.name === "Beast" || c.name === "Elemental (Marath)").slice(0, 16).map((c) => c.id);
// Scripted replies exercise the same two editor states on both sides of a look comparison.
const previewReply = (available, more = {}) => ({ committable: true, available, costs: [], limited: false, ...more });
const whatIfAttack = attackDecision();
whatIfAttack.whatIf = true;
whatIfAttack.refs = whatIfAttack.refs.filter((r) => [1089, 1057, 1027].includes(r.card));
whatIfAttack.options = whatIfAttack.refs.map(() => "attack");
whatIfAttack.max = whatIfAttack.refs.length;
const attackPicks = Object.fromEntries([[1089], [1089, 1057], [1089, 1057, 1027]].map((cards) => {
  const picks = cards.map((card) => whatIfAttack.refs.findIndex((r) => r.card === card && r.to === "Marath") + 1);
  return [picks.join(","), previewReply([], { outcome: {
    ifUnblocked: true,
    players: [{ player: "Marath", damage: 2 * cards.length, life: -2 * cards.length, poison: 0 }],
    damage: cards.map((source) => ({ source, target: "Marath", amount: 2 })),
    creatures: cards.map((card) => ({ card, died: false, zone: "Battlefield" })),
    assumptions: ["No new spells or voluntary activations.", "Assumes no blockers."],
  } })];
}));
const menace = blockDecision([[1041, "You"]]);
menace.whatIf = true;
const menacePick = menace.refs.findIndex((r) => r.card === 1057) + 1;

const MOMENTS = {
  "forecast-if-unblocked": {
    what: "Attack draft, with the damage if unblocked",
    env: fight({ active: "You", attackers: [], phase: "COMBAT_DECLARE_ATTACKERS", tap: false, decision: whatIfAttack }),
    previews: { "": previewReply(whatIfAttack.refs.map((_, i) => i + 1), {
      allAttack: Object.fromEntries(Object.keys(attackPicks).at(-1).split(",").map((key, _, picks) => [key, picks.map(Number)])),
    }), ...attackPicks },
    taps: [1089, 1057, 1027],
    acts: [{ plate: "Marath" }],
  },
  "forecast-incomplete-menace": {
    what: "One creature assigned to a menace attacker",
    env: fight({ active: "Atraxa", attackers: [[1041, "You"]], decision: menace,
      edit: (_, __, card) => { card(1041).keywords = ["Menace"]; } }),
    previews: {
      "": previewReply(menace.refs.map((_, i) => i + 1)),
      [menacePick]: previewReply(menace.refs.flatMap((_, i) => i + 1 === menacePick ? [] : [i + 1]),
        { committable: false, reason: "Steel Overseer needs one more blocker." }),
    },
    taps: [1057],
  },
  ...BATTLE_MOMENTS,
  "my-three-defenders": {
    what: "You attack three opponents · four attackers per seat",
    env: fight({ active: "You", attackers: MY_TWELVE.map((id, i) => [id, ["Marath", "Atraxa", "Dack"][Math.floor(i / 4)]]),
      blockers: [[1064, 1010], [1019, 1090], [1129, 1095]] }),
  },
  "my-twelve": {
    what: "You attack Marath with twelve; eight blockers, two on one attacker",
    env: fight({ active: "You", attackers: MY_TWELVE.map((id) => [id, "Marath"]),
      blockers: [[1015, 1010], [1064, 1010], [1035, 1027], [1153, 1057], [1204, 1089], [1205, 1090], [1101, 1092], [1102, 1093]] }),
  },
  "sixteen-tokens": {
    what: "Marath attacks you with sixteen Beast and Elemental tokens; four are blocked",
    env: fight({ active: "Marath", priority: "Marath", attackers: MARATH_TOKENS.map((id) => [id, "You"]),
      blockers: MINE.slice(0, 4).map((id, i) => [id, MARATH_TOKENS[i]]) }),
  },
  "moment-priority-9": { what: "Turn 9, my main phase: plays lit, an Illusion and a Thopter among them", envs: [at(9, 18), usable9(19)] },
  "moment-priority-15": { what: "Turn 15, my main phase: plays lit, lands and rocks inside my mana piles", envs: [rest(18), usable(19)] },
  "moment-payment": { what: "Paying {1}{U} for Snap after a sweep of my tokens: Arcane Signet already lies alone; no place is free, so the other sources stay lit in their piles", envs: [swept(rest(18)), payment(19)] },
  "moment-payment-rest": { what: "The same table at rest, before the payment", env: swept(rest(18)) },
  "moment-target": { what: "Snap's target: any of Marath's creatures, Beasts and Elementals inside their stacks", envs: [rest(18), target(19)] },
  "moment-target-pile": { what: "Snap's target, Marath's back pile tapped: it opens with the options in it", envs: [rest(18), target(19)], taps: [1102] },
  "moment-swords": { what: "Dack's Swords to Plowshares on the stack, aimed at my Meloku", envs: [mainOf(18, "Dack"), swords(19)] },
  "moment-swords-aside": { what: "The same, the stack set aside: Meloku lit where it stands", envs: [mainOf(18, "Dack"), swords(19)], keys: ["Escape"] },
  "moment-threat": { what: "Dack's first main phase, before attacks: what can come at me", envs: [rest(18), mainOf(19, "Dack")] },
  "moment-opponents-attack": { what: "Marath attacks Dack with four, no blocks yet: the rest of the table", envs: [mainOf(18, "Marath"), fight({ active: "Marath", attackers: [[1015, "Dack"], [1064, "Dack"], [1105, "Dack"], [1157, "Dack"]], phase: "COMBAT_DECLARE_ATTACKERS", priority: "Marath" })] },
  "moment-enters": { what: "A second Wispweaver Angel enters on Dack's side", envs: [rest(19), enters(20)] },
  "pile-mine": { what: "My crowded side: the pile of my Illusions tapped open", env: clone(CROWDED), taps: [myIllusion] },
  "pile-choosing": { what: "A target among my creatures: a pile of unlike creatures of mine tapped, the options in it", envs: [clone(CROWDED), crowdedTarget(20)], mixed: "You" },
  "spread-marath": { what: "Turn 15: Marath's nameplate, then \"See Marath's board\"", env: rest(19), board: ["Marath"] },
  "spread-atraxa": { what: "Turn 15: Atraxa's nameplate, then \"See Atraxa's board\"", env: rest(19), board: ["Atraxa"] },
  "turn-4": { what: "Turn 4 at rest: an early board", env: at(4, 19) },
  "plays": { what: "The turn-4 table as cards are played one after another: a still after each", steps: plays(12) },
  "commander-castable": { what: "Turn 4, my main phase: my commander castable from its portrait on my plate", env: myCommanderCastable(19) },
  "commander-inspect": { what: "Turn 4: a tap on Marath's waiting commander reads it", env: at(4, 19), cmd: ["Marath"] },
  "land-heavy": { what: "A land-heavy table: Atraxa has no creatures but her commander, I have fifteen more lands", env: landHeavy(19) },
  "turn-9": { what: "Turn 9 at rest: a mid board", env: at(9, 19) },
  "turn-15": { what: "Turn 15 at rest: the dense board", env: rest(19) },
  "my-crowded": { what: "My side crowded: twenty more Illusions, a dozen more Elementals, twelve more Islands, six Thopters", env: crowdedSide(19) },
  "token-heavy": { what: "A token-heavy table: twelve Beasts (four tapped), eleven Thopters, twenty Illusions (six tapped), twelve Incubators lying (three tapped)", env: tokenHeavy(19) },
  "dice-low": { what: "Copy piles showing d6 and d20 counts, including a lying pile", env: dicePiles(19, [2, 4, 6, 7, 13, 20], 6) },
  "dice-high": { what: "Copy piles showing percentile dice and a hundreds digit, including a lying pile", env: dicePiles(19, [24, 37, 99, 104], 24) },
  "dice-focus": { what: "Chaos Warp on an Incubator in the 24-copy pile", env: diceFocus(19) },
  "creature-light": { what: "A creature-light side of mine: taxes, locks, an engine and a planeswalker; two Thopters", env: lightSide(19) },
  "usable-in-pile": { what: "My main phase: lands and rocks I can use inside my mana pile, Insight Engine inside my works pile", env: usable(19) },
  "hand-focus": { what: "A tap on a card in my hand: the hand's focus holds it up", env: rest(19), hand: [1004] },
  "stack-at-rest": { what: "Three spells on the stack, the focus set aside: the mats part and the stack rests in the middle", env: withStack(19), keys: ["Escape"] },
  "opponents-duel": {
    what: "Marath attacks Dack with four; Dack Fayden blocks Marath: one duel in the parted middle, the rest laned",
    env: fight({ active: "Marath", attackers: MARATH4, blockers: [[1024, 1015]], priority: "Marath" }),
  },
  "duel-stack-aside": {
    what: "Marath attacks Dack with four, Dack Fayden blocks Marath, three spells set aside: the stack rests beside the duel",
    env: Object.assign(fight({ active: "Marath", attackers: MARATH4, blockers: [[1024, 1015]], priority: "Marath" }), { view: { ...withStack(19).view, active: "Marath", priority: "Marath", phase: "COMBAT_DECLARE_BLOCKERS", combat: fight({ active: "Marath", attackers: MARATH4, blockers: [[1024, 1015]], priority: "Marath" }).view.combat } }),
    keys: ["Escape"],
  },
  "opponents-duels": {
    what: "Marath attacks Dack with four; Dack blocks two: two duels in the parted middle",
    env: fight({ active: "Marath", attackers: MARATH4, blockers: [[1024, 1015], [1129, 1064]], priority: "Marath" }),
  },
  "opponents-crowded": {
    what: "Marath attacks Dack with four, all blocked: the duels do not fit the middle, so the clash rises",
    env: fight({ active: "Marath", attackers: MARATH4, blockers: [[1024, 1015], [1129, 1064], [1048, 1105], [1080, 1157]], priority: "Marath" }),
  },
  "seat-leaves": { what: "Dack has lost: two opponents share the width three had; Dack's plate is a small chip", envs: [rest(19), gone(20, ["Dack"])] },
  "one-opponent": { what: "Dack and Marath have lost: Atraxa's leaf takes the whole width", envs: [rest(19), gone(20, ["Dack"]), gone(21, ["Dack", "Marath"])] },
  "attacked-by-six": { what: "Atraxa attacks me with six; no blockers declared", env: fight({ active: "Atraxa", attackers: atraxa6, priority: "Atraxa" }) },
  "choosing-blocks": {
    what: "My block decision: Master of Waves on Steel Overseer, Mulldrifter on Chrome Host Seedshark, Meloku held",
    env: fight({ active: "Atraxa", attackers: atraxa6, decision: blockDecision(atraxa6) }),
    taps: [1057, 1041, 1141, 1117, 1089],
  },
  "blocks-declared": { what: "The owner's still, redone: four of mine block, Tekuthal and Phyrexian Metamorph unblocked", env: fight({ active: "Atraxa", attackers: atraxa6, blockers: BLOCKS4, priority: "Atraxa", phase: "COMBAT_DECLARE_BLOCKERS" }) },
  "my-attack-choosing": { what: "My attack decision: Meloku, Master of Waves and Faerie Mastermind picked at Marath", env: fight({ active: "You", attackers: [], phase: "COMBAT_DECLARE_ATTACKERS", tap: false, decision: attackDecision() }), taps: [1089, 1057, 1027] },
  "my-attack-blocked": {
    what: "I attack Marath with four; Marath blocks Meloku with Herd Baloth and Master of Waves with a Beast",
    env: fight({ active: "You", attackers: [[1089, "Marath"], [1057, "Marath"], [1027, "Marath"], [1090, "Marath"]], blockers: [[1064, 1089], [1066, 1057]], priority: "You" }),
  },
  "opponents-attack": { what: "Marath attacks Dack with four, no blocks yet: the table form", env: fight({ active: "Marath", attackers: [[1015, "Dack"], [1064, "Dack"], [1105, "Dack"], [1157, "Dack"]], phase: "COMBAT_DECLARE_ATTACKERS", priority: "Marath" }) },
  "split-attack": {
    what: "Atraxa attacks me with three and Dack with two; I block one, Dack blocks one (three rows)",
    env: fight({ active: "Atraxa", attackers: [[1019, "You"], [1041, "You"], [1169, "You"], [1117, "Dack"], [1221, "Dack"]], blockers: [[1089, 1041], [1129, 1117]], priority: "Atraxa" }),
  },
  "before-combat": { what: "The table before Atraxa's attack (to compare with home-again)", env: rest(19) },
  "damage-dealt": {
    what: "Combat damage: the plaque says what was dealt (3), Master of Waves gone to the graveyard, the blocked column keeps its clasp",
    envs: [rest(19), fight({ active: "Atraxa", attackers: atraxa6, priority: "Atraxa" }), Object.assign(fight({ active: "Atraxa", attackers: atraxa6, blockers: BLOCKS4, priority: "Atraxa" }), { v: 21 }), dealt(22, "COMBAT_DAMAGE")],
  },
  "home-again": {
    what: "After combat: everyone home, Atraxa's six turned for tapped, Master of Waves gone, life 23",
    envs: [rest(19), fight({ active: "Atraxa", attackers: atraxa6, priority: "Atraxa" }), Object.assign(fight({ active: "Atraxa", attackers: atraxa6, blockers: BLOCKS4, priority: "Atraxa" }), { v: 21 }), dealt(22, "COMBAT_DAMAGE"), Object.assign(dealt(23, "MAIN2", false), {})],
  },
  "one-attacker": { what: "Atraxa attacks me alone: the same picture, one column", env: fight({ active: "Atraxa", attackers: [[1019, "You"]], priority: "Atraxa" }) },
  "double-block": {
    what: "Atraxa attacks me with six; Master of Waves and Mulldrifter both block Atraxa, Meloku blocks Steel Overseer",
    env: fight({ active: "Atraxa", attackers: atraxa6, blockers: [[1057, 1019], [1141, 1019], [1089, 1041]], priority: "Atraxa" }),
  },
  "planeswalker": {
    what: "Dack attacks Tezzeret, Atraxa's planeswalker, with Wispweaver Angel and Dack Fayden, and Atraxa with Fiend Hunter; Atraxa blocks the Angel",
    env: fight({ active: "Dack", attackers: [[1129, 1073], [1024, 1073], [1048, "Atraxa"]], blockers: [[1221, 1129]], priority: "Dack" }),
  },
  "eleven-and-seven": {
    what: "Marath attacks me with eleven (four of them identical Beasts); seven of mine block, two on the last Beast",
    env: fight({
      active: "Marath",
      priority: "Marath",
      attackers: [1015, 1064, 1035, 1153, 1204, 1205, 1101, 1066, 1105, 1157, 1158].map((id) => [id, "You"]),
      blockers: [[1089, 1015], [1057, 1064], [1027, 1035], [1141, 1153], [1090, 1204], [1142, 1158], [1010, 1158]],
      edit: (e, seat, card) => { card(1158).keywords = ["Trample"]; },
    }),
  },
  "trample": {
    what: "Trample · Atraxa deals 1 to Master of Waves and 7 to You; Master of Waves deals 2 back",
    envs: [
      fight({
        active: "Atraxa", attackers: [[1019, "You"]], blockers: [[1057, 1019]], priority: "Atraxa",
        edit: (e, seat, card) => { card(1019).keywords = ["Trample"]; },
      }),
      Object.assign(fight({
        active: "Atraxa", attackers: [[1019, "You"]], blockers: [[1057, 1019]], priority: "Atraxa", phase: "COMBAT_DAMAGE",
        edit: (e, seat, card) => {
          card(1019).keywords = ["Trample"];
          const me = seat("You"), blocker = card(1057);
          me.life -= 7;
          me.graveyard.push(blocker);
          me.battlefield = me.battlefield.filter((c) => c.id !== blocker.id);
          e.view.combat.blockers = [];
          e.view.combat.damage = [
            { source: 1019, target: 1057, defender: "You", amount: 1 },
            { source: 1019, target: "You", defender: "You", amount: 7 },
            { source: 1057, target: 1019, defender: null, amount: 2 },
          ];
        },
      }), { v: 21 }),
    ],
  },
  "trample-declared": {
    what: "Trample · Atraxa blocked by Master of Waves, before damage: what may go through is only possible",
    env: fight({
      active: "Atraxa", attackers: [[1019, "You"], [1169, "You"]], blockers: [[1057, 1019]], priority: "Atraxa",
      edit: (e, seat, card) => { card(1019).keywords = ["Trample"]; },
    }),
  },
  "my-two-defenders": {
    what: "You attack Marath with three and Dack with two; each blocks one: both fights side by side under their plates",
    env: fight({ active: "You", attackers: [[1089, "Marath"], [1057, "Marath"], [1027, "Marath"], [1090, "Dack"], [1141, "Dack"]], blockers: [[1064, 1089], [1129, 1090]] }),
  },
  "declare-attackers": { what: "My attack decision, nothing picked yet: my creatures wait in the back row, the arrow shows where they will go", env: fight({ active: "You", attackers: [], phase: "COMBAT_DECLARE_ATTACKERS", tap: false, decision: attackDecision() }) },
  "declare-attack-split": {
    what: "My attack decision: three picked at Marath, then Dack's plate tapped and two more sent there by a drag",
    env: fight({ active: "You", attackers: [], phase: "COMBAT_DECLARE_ATTACKERS", tap: false, decision: attackDecision() }),
    taps: [1089, 1057, 1027], drags: [[1090, "Dack"], [1141, "Dack"]],
  },
  "declare-blocks": { what: "My block decision, nothing picked yet: Atraxa's six over my back row", env: fight({ active: "Atraxa", attackers: atraxa6, decision: blockDecision(atraxa6) }) },
  "declare-double-block": {
    what: "My block decision: Master of Waves and Mulldrifter both on Atraxa, Meloku on Steel Overseer",
    env: fight({ active: "Atraxa", attackers: atraxa6, decision: blockDecision(atraxa6) }),
    taps: [1057, 1019, 1141, 1019, 1089, 1041],
  },
  "double-strike": {
    what: "Double strike · after the first damage step, Steel Overseer has dealt 6 and Meloku has died",
    envs: [
      fight({
        active: "Atraxa", attackers: [[1041, "You"], [1169, "You"]], blockers: [[1089, 1041]], priority: "Atraxa",
        edit: (e, seat, card) => { card(1041).keywords = ["Double strike"]; },
      }),
      Object.assign(fight({
        active: "Atraxa", attackers: [[1041, "You"], [1169, "You"]], blockers: [[1089, 1041]], priority: "Atraxa", phase: "COMBAT_FIRST_STRIKE_DAMAGE",
        edit: (e, seat, card) => {
          card(1041).keywords = ["Double strike"];
          const me = seat("You"), blocker = card(1089);
          me.graveyard.push(blocker);
          me.battlefield = me.battlefield.filter((c) => c.id !== blocker.id);
          e.view.combat.blockers = [];
          e.view.combat.damage = [{ source: 1041, target: 1089, defender: "You", amount: 6 }];
        },
      }), { v: 21 }),
    ],
  },
  "split-player-walker": {
    what: "Split attack · Dack attacks You, Atraxa, and Tezzeret in one combat",
    env: fight({ active: "Dack", attackers: [[1048, "You"], [1049, "Atraxa"], [1129, 1073]], blockers: [[1221, 1129]], priority: "Dack" }),
  },
};


const nineteen = dicePiles(19, [19]);
const firstIllusion = nineteen.view.players[0].battlefield.find((c) => c.name === "Illusion").id;
const overflow = (() => {
  const e = fight({ active: "Atraxa", attackers: atraxa6, decision: blockDecision(atraxa6) });
  const foe = e.view.players.find((p) => p.name === "Atraxa");
  const named = new Map(e.view.players.filter((p) => p !== foe)
    .flatMap((p) => p.battlefield).filter((c) => /Creature/.test(c.type)).map((c) => [c.name, c]));
  const extra = [...named.values()].slice(0, 9).flatMap((c) => copies(c, 1, { owner: foe.name, controller: foe.name, tapped: true }));
  foe.battlefield.push(...extra);
  e.view.combat.attackers.push(...extra.map((c) => ({ id: c.id, defender: "You", blocked: false })));
  Object.assign(e.decision, blockDecision(e.view.combat.attackers.map((a) => [a.id, a.defender])));
  return e;
})();

const CARD_SETS = {
  "set-pile-rest": { what: "A mixed permanent pile opened at rest", env: rest(19), review: [{ pile: "bo" }] },
  "set-pile-declare": { what: "The planeswalker pile opened above an assigned attacker and its attack beam",
    env: { ...BATTLE.plan, decision: { ...BATTLE.plan.decision, ...attackDecision([TEZZERET, 1118]) } },
    review: [{ card: 1089 }, { plate: "ana" }, { card: 1043 }] },
  "set-pile-target": { what: "A target inside a pile", env: target(19), review: [{ card: 1102 }], finish: { sifted: 1104 } },
  "set-graveyard": { what: "The near seat’s graveyard opened from the nameplate", env: rest(19),
    review: [{ selector: '[data-plate="You"] [data-zone="graveyard"]' }] },
  "set-copies": { what: "Nineteen copies opened as a set", env: nineteen, review: [{ card: firstIllusion }] },
  "set-battle-overflow": { what: "The overflow of the opposing attack line opened", env: overflow, review: [{ overflow: true }] },
};
Object.assign(MOMENTS, CARD_SETS);

const fixtureUrl = (name) => `/combat-fixture/${name}.json`;
const scenarioOf = (m) => ({ catalog: design.catalog, previews: m.previews, envelopes: m.steps ? [m.steps[0].env] : (m.envs ?? [m.env]) });

async function settle(page) {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(() => window.__deckmaster.settled(), null, { timeout: 60000, polling: 100 });
}

/** Tap the middle of the hit group holding this card. */
async function tapCard(page, card) {
  const face = page.locator(`[data-combat-card="${card}"]`).first();
  const printed = (await face.count()) ? await face.boundingBox() : null;
  if (printed) {
    await page.mouse.click(printed.x + printed.width / 2, printed.y + printed.height / 2);
    return settle(page);
  }
  const { x, y } = await locate(page, { card });
  await page.mouse.click(x, y);
  await settle(page);
}

const copyPileFixture = () => ({ catalog: design.catalog, envelopes: [MOMENTS["dice-high"].env] });
module.exports = { MOMENTS, CARD_SETS, design, BATTLE, copyPileFixture, fixtures: { fight, attackDecision, blockDecision, playDecision, rest, clone, base, dealt, MINE, TEZZERET, ATRAXA6, snapOnStack } };

if (require.main === module) (async () => {
  // --viewport WxH: CSS px (the table scales with it: twice the iPad's is the same picture at twice the detail).
  const args = process.argv.slice(2), audit = args.includes("--audit"), sized = args.indexOf("--viewport");
  const [vw, vh] = sized < 0 ? [1210, 834] : args.splice(sized, 2)[1].split("x").map(Number);
  const [outDir = "combat-stills", onlyArg] = args.filter((arg) => arg !== "--audit");
  const audits = [];
  const viewport = { width: vw, height: vh };
  const only = onlyArg ? new Set(onlyArg.split(",")) : null;
  const { base: url, server } = await serve();
  const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2, baseURL: url });
  try {
    fs.mkdirSync(outDir, { recursive: true });
    for (const [name, m] of Object.entries(MOMENTS)) {
      if (only && !only.has(name)) continue;
      const page = await ctx.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(String(e)));
      // The art loader swallows failed loads and draws a blank face; a still without its art is no evidence.
      page.on("response", (r) => {
        if (r.status() >= 400 && r.url().includes("/cache/card/")) errors.push(`printed image ${r.status()}: ${r.url()}`);
      });
      page.on("response", (r) => { if (r.status() >= 400 && r.url().includes("/cache/cards/art/")) errors.push(`art ${r.status()}: ${r.url()}`); });
      page.on("requestfailed", (r) => { if (r.url().includes("/cache/cards/art/")) errors.push(`art failed: ${r.url()}`); });
      const capture = async (name, label, gate) => {
        if (errors.length) throw new Error(`${name}: ${errors.join(" | ")}`);
        if (!audit) {
          await page.screenshot({ path: path.join(outDir, `${name}.jpg`), type: "jpeg", quality: 88 });
          return;
        }
        const still = `${name}.png`;
        await page.screenshot({ path: path.join(outDir, still) });
        const objects = (await page.evaluate(TRACK)).objects;
        const measurement = gate ? await page.evaluate(AUDIT, 4) : {};
        // What the still cost to draw: the last frame's draw calls and triangles, the cards and sprites in their batches.
        const render = await page.evaluate(() => (({ calls, triangles, cards, cardBatches, sprites, spriteBatches }) => ({ calls, triangles, cards, cardBatches, sprites, spriteBatches }))(window.__deckmaster.scene.stats()));
        audits.push({ frame: audits.length + 1, label, still, gate, objects, render, ...measurement });
      };
      await page.route(fixtureUrl(name), (r) => r.fulfill({ json: scenarioOf(m) }));
      await page.goto(`index.html?script=${fixtureUrl(name)}`);
      await page.waitForFunction(() => window.__deckmaster && window.__deckmaster.seats().length > 0, null, { timeout: 30000 });
      await settle(page);
      // A sequence: a still after each envelope, pushed one at a time as the bridge would.
      if (m.steps) {
        for (const [i, st] of m.steps.entries()) {
          if (i) await page.evaluate((e) => window.__deckmaster.script.push(e), st.env);
          await settle(page);
          const stepName = `${name}-${String(i + 1).padStart(2, "0")}`;
          await capture(stepName, st.what, true);
          console.log(`${stepName}: ${st.what}`);
        }
        await page.close();
        continue;
      }
      for (const c of m.taps ?? []) await tapCard(page, c);
      for (const gesture of m.review ?? []) {
        const pt = await locate(page, gesture);
        await page.mouse.click(pt.x, pt.y);
        await settle(page);
      }
      if (m.review) {
        const caption = page.locator(".l-sift, [data-battle-spread] header");
        await caption.waitFor({ state: "visible" });
        const box = await caption.boundingBox();
        if (!box || box.y < 0 || box.y + box.height > viewport.height) throw new Error(`${name}: caption lies outside the viewport`);
        await page.waitForTimeout(380);
      }
      // The battle focus: taps on printed faces and nameplates, in order.
      for (const a of m.acts ?? []) {
        await page.waitForTimeout(380);   // the faces glide to their places
        if (a.plate) {
          const r = await page.locator(`[data-plate="${a.plate}"]`).boundingBox();
          await page.mouse.click(r.x + r.width * 0.3, r.y + r.height / 2);
          await settle(page);
        } else await tapCard(page, a.card);
      }
      // A printed face dragged onto a seat's nameplate.
      for (const [c, seat] of m.drags ?? []) {
        await page.waitForTimeout(450);   // the faces glide to their places
        const from = await page.locator(`[data-combat-card="${c}"]`).first().boundingBox();
        const to = await page.locator(`[data-plate="${seat}"]`).boundingBox();
        await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
        await page.mouse.down();
        for (let i = 1; i <= 8; i++) await page.mouse.move(from.x + from.width / 2 + ((to.x + to.width / 2 - from.x - from.width / 2) * i) / 8, from.y + from.height / 2 + ((to.y + to.height / 2 - from.y - from.height / 2) * i) / 8);
        await page.mouse.up();
        await settle(page);
      }
      if (m.mixed) {
        // A pile of that seat's holding unlike cards (a fan), tapped in its middle.
        const env = (m.envs ?? [m.env]).at(-1), names = new Map(env.view.players.flatMap((p) => p.battlefield).map((c) => [c.id, c.name]));
        const gs = await page.evaluate((seat) => window.__deckmaster.hits().filter((h) => h.seat === seat && h.kind === "pile" && h.members.length > 1), m.mixed);
        const g = gs.find((h) => new Set(h.members.map((id) => names.get(id))).size > 1);
        if (!g) throw new Error(`no mixed pile of ${m.mixed}`);
        await page.mouse.click(g.quad.reduce((t, q) => t + q.x, 0) / 4, g.quad.reduce((t, q) => t + q.y, 0) / 4);
        await settle(page);
      }
      for (const seat of m.cmd ?? []) {
        await page.click(`[data-plate="${seat}"] [data-cmd]`);
        await settle(page);
      }
      for (const seat of m.board ?? []) {
        await page.click(`[data-plate="${seat}"]`);
        await settle(page);
        await page.click(`[data-fk="board:${seat}"]`);
        await page.locator(".l-sift").waitFor({ state: "visible" });
        await settle(page);
      }
      for (const c of m.hand ?? []) {
        await page.click(`.g-hand [data-id="${c}"]`);
        await page.locator(".inspector.from-hand").waitFor({ state: "visible" });
        await settle(page);
      }
      for (const k of m.keys ?? []) {
        await page.keyboard.press(k);
        await settle(page);
      }
      await settle(page);
      if (await page.locator(".battle-focus").count()) await page.waitForTimeout(400);
      // Spread and hand are inspected visually. The sampled audit measures the table and its stack target.
      await capture(name, m.what, !m.board && !m.hand && !m.review);
      console.log(`${name}: ${m.what}`);
      await page.close();
    }
    if (audit) fs.writeFileSync(path.join(outDir, "audit.json"), JSON.stringify({ viewport: [viewport.width, viewport.height], audits }));
  } finally {
    await ctx.close();
    await browser.close();
    server.close();
  }
})();
