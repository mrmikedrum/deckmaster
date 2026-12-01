// Declaring attackers on the board, as scripted clips to watch: the turn-15 design table, my creatures against three
// opponents and Atraxa's planeswalkers. Each clip is a first envelope and beats of [at ms, caption, envelope | gesture];
// captions come up before their beat and taps and drags are marked (reel.js `annotate`).
const { fixtures: F, design } = require("../combat-stills.js");

const WALKERS = [F.TEZZERET, 1118]; // Tezzeret, Cruel Captain and Wrenn and Realmbreaker: Atraxa's
const SEATS = ["Marath", "Atraxa", "Dack"];
const ILLUSIONS = [1092, 1093, 1144, 1145, 1194, 1195, 1196];
const INSIGHT = 1091, SNAP = 1004;
const me = (e) => e.view.players.find((p) => p.name === "You");
/** My untapped creatures, as the attack would list them. */
const attackers = (e) => me(e).battlefield.filter((c) => /Creature/.test(c.type) && !c.tapped).map((c) => c.id);
const pairs = (e, tos = [...SEATS, ...WALKERS]) => attackers(e).flatMap((card) => tos.map((to) => ({ card, to })));
const decision = (id, kind, turn, refs, more = {}) => ({ gen: 1, id, kind, turn, prompt: "", repeat: false, mine: true, options: refs.map(() => kind), refs, min: 0, max: refs.length, ...more });

/** My turn, in `phase`, with `edit` applied to the table first. */
function mine(v, phase, edit) {
  const e = F.rest(v);
  e.view = { ...e.view, active: "You", priority: "You", phase, combat: { ordinal: 1, attackers: [], blockers: [] } };
  if (edit) edit(e);
  return e;
}
/** Every Illusion of mine ready: a pile of seven twins. */
const sevenIllusions = (e) => me(e).battlefield.forEach((c) => { if (ILLUSIONS.includes(c.id)) c.tapped = false; });

/** The attack decision itself. */
function declare(v, edit) {
  const e = mine(v, "COMBAT_DECLARE_ATTACKERS", edit);
  e.decision = decision(8, "attack", "T15 attackers", pairs(e), { prompt: "attackers, at most one defender each" });
  return e;
}
/** Beginning of combat, merged with the attack: pass, Insight Engine's ability, Snap from my hand, and the attack ahead. */
function begin(v, edit, id = 6) {
  const e = mine(v, "COMBAT_BEGIN", edit);
  const plays = [["Insight Engine: put a charge counter on it", INSIGHT, false], ["Snap", SNAP, true]];
  e.decision = { gen: 1, id, kind: "play", turn: "T15 combat", prompt: "", repeat: false, mine: true, min: 1, max: 1,
    options: ["pass", ...plays.map(([l]) => l)], refs: [{}, ...plays.map(([, card, spell]) => ({ card, spell }))], ahead: { kind: "attack", refs: pairs(e) } };
  return e;
}
/** My attack declared: `attackers` as [id, defender], `blockers` as [blocker, attacker]. */
const declared = (v, attackers, o = {}) => Object.assign(F.fight({ active: "You", attackers, phase: "COMBAT_DECLARE_ATTACKERS", priority: "Marath", ...o }), { v });

/** A bridge status for the preceding answer, when a scene depends on its confirmation. */
function status(e, previous, attempt, state = "applied") {
  const { id, kind, turn, prompt, options } = previous.decision;
  return { ...e, answer: { id, key: [kind, turn, prompt, options.length, ...options.slice(0, 6)].join("|"), attempt, state } };
}

const tap = (card) => ({ gesture: { face: { card } } });
const plate = (seat) => ({ gesture: { face: { plate: seat } } });
const drag = (card, onto) => ({ gesture: { face: { card }, onto: typeof onto === "string" ? { plate: onto } : { card: onto } } });
const press = (button) => ({ gesture: { button } });
/** A card laid out in a pile opened to choose from. */
const sifted = (card) => ({ gesture: { tap: { sifted: card } } });

const MELOKU = 1089, WAVES = 1057, FAERIE = 1027, ROGUE = 1090, DRIFTER = 1141;

function clip(name, about, first, beats) {
  let v = first.v;
  const made = beats.map(([at, label, b, more]) => ({ at, label, ...(b.view ? { push: { ...b, v: ++v } } : b), ...(more || {}) }));
  return { name, about, manual: true, annotate: true, ms: made.at(-1).at + 2600, first, beats: made };
}

const TWO = [[MELOKU, "Marath"], [WAVES, "Marath"]];
const blocksIn = (v, attackers, blockers) => declared(v, attackers, { phase: "COMBAT_DECLARE_BLOCKERS", priority: "You", blockers, decision: F.playDecision(31, [["Snap", SNAP]]) });

const CLIPS = [
  clip("01-plain", "A plain attack: one creature by tap, then tap; one by a drag. The beams stay until I declare.", declare(20), [
    [1500, "Tap mode: tap Meloku to pick it up", tap(MELOKU)],
    [3600, "then tap Marath: the beam lands", plate("Marath")],
    [6000, "Drag mode: drag Master of Waves to Marath", drag(WAVES, "Marath")],
    [9000, "Attack (2) declares", press("Attack (2)")],
    [9500, "Declared: the table's own lanes take over", declared(21, TWO), { caption: false }],
  ]),
  clip("02-targets", "A planeswalker and a player. Targets are whatever the engine's refs name; nothing in the client knows what a planeswalker is.", declare(20), [
    [1500, "Tap Meloku", tap(MELOKU)],
    [3600, "Atraxa's planeswalkers lie in a pile: tap it", tap(F.TEZZERET)],
    [6200, "It opens with what can be attacked lit: Tezzeret", sifted(F.TEZZERET)],
    [9000, "Drag Faerie Mastermind to Atraxa herself", drag(FAERIE, "Atraxa")],
    [12000, "Drag Whirler Rogue onto the pile", drag(ROGUE, 1118)],
    [14600, "and choose Wrenn and Realmbreaker", sifted(1118)],
  ]),
  clip("03-split", "Two opponents, split: two picked up together go at Marath, one is dragged to Dack.", declare(20), [
    [1500, "Pick up Meloku", tap(MELOKU)],
    [3000, "and Master of Waves", tap(WAVES)],
    [4800, "Both at Marath with one tap", plate("Marath")],
    [7200, "Drag Mulldrifter to Dack", drag(DRIFTER, "Dack")],
    [10000, "Each plate wears what is coming at it", press("Attack (3)")],
    [10500, "Declared", declared(21, [...TWO, [DRIFTER, "Dack"]]), { caption: false }],
  ]),
  clip("04-piles", "Piles: a drag sends all seven Illusions; taps count up one at a time, shown on the pile's die.", declare(20, sevenIllusions), [
    [1500, "Drag the pile of seven Illusions to Marath: all seven go", drag(ILLUSIONS[0], "Marath")],
    [4800, "Clear", press("Clear")],
    [6400, "Tap the pile: one picked up, counted on its die", tap(ILLUSIONS[0])],
    [8000, "again: two", tap(ILLUSIONS[0])],
    [9600, "again: three", tap(ILLUSIONS[0])],
    [11600, "Tap Atraxa: three of the seven attack her", plate("Atraxa")],
  ]),
  clip("05-all-attack", "All attack picks up every creature as if each had been tapped, then one tap on a target sends them.", declare(20), [
    [1500, "All attack: everything is picked up", press("All attack")],
    [4200, "Tap Dack: they all go at him", plate("Dack")],
  ]),
  clip("06-change", "Changing an assignment, then abandoning one.", declare(20), [
    [1500, "Meloku is sent at Marath", drag(MELOKU, "Marath")],
    [4600, "Tap Meloku: taken back and picked up afresh", tap(MELOKU)],
    [6800, "Tap Atraxa: it attacks her instead", plate("Atraxa")],
    [9200, "Tap Meloku again: picked up", tap(MELOKU)],
    [11200, "Tap something that cannot be attacked: it is put down, unassigned", tap(1002)],
  ]),
  clip("07-plan", "Plan: the battle focus on my picks, to look at only. Nameplates page between opponents; the board keeps every pick.", declare(20), [
    [1200, "Two at Marath", drag(MELOKU, "Marath")],
    [3000, "", drag(WAVES, "Marath"), { caption: false }],
    [4800, "One at Atraxa", drag(FAERIE, "Atraxa")],
    [7200, "Plan", press("Plan")],
    [10200, "Atraxa's nameplate: her side, and who I sent", plate("Atraxa")],
    [13200, "Back to the board: nothing has changed", press("Back to the board")],
  ]),
  clip("08-merged", "Merged priority: at beginning of combat I only assign. The client passes that stop for me, and when the engine asks for attackers it answers from what I stated.", begin(20), [
    [1500, "Beginning of combat: I may attack, or use Insight Engine (pale ring)", drag(MELOKU, "Marath")],
    [4200, "", drag(WAVES, "Marath"), { caption: false }],
    [7000, "Attack (2): the stop is passed for me", press("Attack (2)")],
    [7600, "Waiting: opponents may respond", status(mine(21, "COMBAT_BEGIN", (e) => { e.view.priority = "Marath"; }), begin(20), 1, "working")],
    [10200, "No one did. The engine asks for attackers: answered from what I stated", status(declare(22), begin(20), 1)],
    [10800, "Declared without another press", declared(23, TWO), { caption: false }],
  ]),
  clip("08b-merged-changed", "The same, but Dack responds: a creature arrives at instant speed. Nothing is sent for me; my picks are kept to confirm or adjust.", begin(20), [
    [1500, "I assign two at Dack", drag(MELOKU, "Dack")],
    [4000, "", drag(WAVES, "Dack"), { caption: false }],
    [6600, "Attack (2)", press("Attack (2)")],
    [7200, "Dack responds: Restoration Angel, with flash", Object.assign(mine(21, "COMBAT_BEGIN", (e) => {
      e.view.stack = [{ id: 9300, source: { id: 9300, name: "Restoration Angel", owner: "Dack", controller: "Dack", type: "Creature - Angel", zone: "stack" }, controller: "Dack", spell: true, text: "Restoration Angel", targets: [] }];
    }), { decision: { gen: 1, id: 40, kind: "play", turn: "T15 Dack combat", prompt: "", repeat: false, mine: true, options: ["pass"], refs: [{}], min: 1, max: 1 } })],
    [10200, "OK", press("OK")],
    [10800, "It resolved: the stop comes round, and I am asked", begin(22, (e) => {
      const dack = e.view.players.find((p) => p.name === "Dack");
      dack.battlefield.push({ ...dack.battlefield.find((c) => c.id === 1049), id: 9300, tapped: false });
    }, 41)],
    [14200, "I move Master of Waves to Marath instead", drag(WAVES, "Marath")],
    [17000, "and confirm", press("Attack (2)")],
  ]),
  clip("09-activate", "Activating with attackers assigned: before or after they are declared? My picks are kept either way.", begin(20), [
    [1500, "Two assigned at Marath", drag(MELOKU, "Marath")],
    [3600, "", drag(WAVES, "Marath"), { caption: false }],
    [6000, "Insight Engine has an ability to use (lit apart, in its pile)", tap(INSIGHT)],
    [8200, "", sifted(INSIGHT), { caption: false }],
    [10400, "Its ability", { gesture: { action: 0 } }],
    [13400, "After: it waits until attackers are declared", press("After")],
    [16200, "I can keep assigning", drag(FAERIE, "Atraxa")],
    [19000, "Attack (3)", press("Attack (3)")],
    [19600, "Attackers are asked for and answered", status(declare(21), begin(20), 1)],
    [20200, "Declared; I have priority, and the ability is played for me", status(Object.assign(declared(22, [...TWO, [FAERIE, "Atraxa"]], { priority: "You" }), { decision: { gen: 1, id: 44, kind: "play", turn: "T15 attackers", prompt: "", repeat: false, mine: true, options: ["pass", "Insight Engine: put a charge counter on it"], refs: [{}, { card: INSIGHT, spell: false }], min: 1, max: 1 } }), declare(21), 2)],
    [20800, "On the stack", Object.assign(declared(23, [...TWO, [FAERIE, "Atraxa"]], { priority: "You", edit: (e) => {
      e.view.stack = [{ id: 9400, source: { ...me(e).battlefield.find((c) => c.id === INSIGHT) }, controller: "You", spell: false, text: "Insight Engine - Put a charge counter on Insight Engine.", targets: [] }];
    } }), { decision: { gen: 1, id: 45, kind: "play", turn: "T15 attackers", prompt: "", repeat: false, mine: true, options: ["pass"], refs: [{}], min: 1, max: 1 } }), { caption: false }],
  ]),
  (() => {
    const six = F.ATRAXA6.map((id) => [id, "You"]);
    const attacked = (v, phase, o = {}) => Object.assign(F.fight({ active: "Atraxa", attackers: six, phase, ...o }), { v });
    const pass = { gen: 1, id: 50, kind: "play", turn: "T15 Atraxa attackers", prompt: "", repeat: false, mine: false, options: ["pass", "Snap"], refs: [{}, { card: SNAP, spell: true }], min: 1, max: 1 };
    const BLOCKS = [[WAVES, 1019], [DRIFTER, 1019], [MELOKU, 1041]];
    const dealt = attacked(24, "COMBAT_DAMAGE", { blockers: BLOCKS, priority: "Atraxa", edit: (e, seat) => {
      seat("You").life -= 9;
      e.view.combat.damage = [{ source: 1117, target: "You", defender: "You", amount: 2 }, { source: 1169, target: "You", defender: "You", amount: 3 }, { source: 1221, target: "You", defender: "You", amount: 3 }, { source: 1072, target: "You", defender: "You", amount: 1 },
        { source: 1041, target: MELOKU, defender: "You", amount: 2 }, { source: MELOKU, target: 1041, defender: null, amount: 2 }];
    } });
    return clip("10-attacked", "Attacked: I stay on the board, where I act. Plan looks at the fight without passing; Declare blockers passes on to my blocks, in the focus.", Object.assign(F.rest(19), { v: 19 }), [
      [1200, "Atraxa attacks me with six: I stay on the board, with priority", attacked(20, "COMBAT_DECLARE_ATTACKERS", { priority: "You", decision: pass })],
      [4600, "Plan: the fight, to look at. Nothing is passed", press("Plan")],
      [8000, "Back to the board", press("Back to the board")],
      [10600, "Declare blockers: priority passes", press("Declare blockers")],
      [11200, "My block decision opens the focus", attacked(21, "COMBAT_DECLARE_BLOCKERS", { decision: F.blockDecision(six) })],
      [13800, "Master of Waves", tap(WAVES)],
      [15000, "blocks Atraxa", tap(1019)],
      [16800, "Mulldrifter with it", tap(DRIFTER)],
      [18000, "", tap(1019), { caption: false }],
      [19800, "Meloku onto Steel Overseer", drag(MELOKU, 1041)],
      [22400, "Block (3)", press("Block (3)")],
      [23000, "Blocks declared", attacked(22, "COMBAT_DECLARE_BLOCKERS", { blockers: BLOCKS, priority: "Atraxa" }), { caption: false }],
      [25600, "Damage", dealt],
    ]);
  })(),
  clip("11-blocks-arrive", "My attack: I declare on the board and stay there while Marath decides. When the blocks are in, the focus opens and holds through damage.", declare(20), [
    [1500, "Meloku, Master of Waves, Faerie Mastermind, Whirler Rogue", tap(MELOKU)],
    [2400, "", tap(WAVES), { caption: false }],
    [3300, "", tap(FAERIE), { caption: false }],
    [4200, "", tap(ROGUE), { caption: false }],
    [6000, "at Marath", plate("Marath")],
    [8600, "Attack (4)", press("Attack (4)")],
    [9200, "Declared: still the board while Marath decides", declared(21, [[MELOKU, "Marath"], [WAVES, "Marath"], [FAERIE, "Marath"], [ROGUE, "Marath"]])],
    [12600, "Blocks are in: the focus opens on the outcome", blocksIn(22, [[MELOKU, "Marath"], [WAVES, "Marath"], [FAERIE, "Marath"], [ROGUE, "Marath"]], [[1064, MELOKU], [1066, WAVES]])],
    [16600, "Pass", press("Pass")],
    [17200, "Damage", declared(23, [[MELOKU, "Marath"], [WAVES, "Marath"], [FAERIE, "Marath"], [ROGUE, "Marath"]], {
      phase: "COMBAT_DAMAGE", blockers: [[1064, MELOKU], [1066, WAVES]],
      edit: (e, seat, card) => {
        const mine = seat("You"), waves = card(WAVES);
        seat("Marath").life -= 4;
        mine.graveyard = [...(mine.graveyard || []), waves];
        mine.battlefield = mine.battlefield.filter((c) => c.id !== WAVES);
        e.view.combat.damage = [
          { source: FAERIE, target: "Marath", defender: "Marath", amount: 2 }, { source: ROGUE, target: "Marath", defender: "Marath", amount: 2 },
          { source: WAVES, target: 1066, defender: "Marath", amount: 2 }, { source: 1066, target: WAVES, defender: null, amount: 4 },
          { source: MELOKU, target: 1064, defender: "Marath", amount: 2 }, { source: 1064, target: MELOKU, defender: null, amount: 4 },
        ];
      },
    })],
  ]),
];

module.exports = { CLIPS, catalog: design.catalog };
