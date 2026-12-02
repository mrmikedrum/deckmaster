// 4. attack and 5. block. Option numbers are 1-based positions in decision.options/refs.
//    attack refs: one per (creature, defender), creature-major: option = 3 * creatureIndex + defenderIndex + 1, with the
//    defenders Marath (plate "ana"), Atraxa ("bo"), Dack ("cy").
const { test, expect, snapshot, withDecision, find, keyOf, STATES } = require("./harness.js");

const ATTACKERS = ["Meloku the Clouded Mirror", "Master of Waves", "Faerie Mastermind", "Whirler Rogue"];
const idOf = (s, n) => find(s, "You", n).id;

test.describe("attack", () => {
  test("declaring stays on the board and a plan’s copy die opens a card set", async ({ table }) => {
    const s = snapshot("attack");
    await table.open(s);
    await expect(table.page.locator(".battle-focus")).toHaveCount(0);
    const meloku = idOf(s, ATTACKERS[0]);
    await table.tapCard(meloku); await table.tapPlate("ana");            // Marath
    await expect(table.page.locator(".battle-focus")).toHaveCount(0);
    await table.press("Plan");
    await expect(table.page.locator(".battle-focus[data-battle-plan]")).toHaveCount(1);
    await expect(table.page.locator(`[data-combat-card="${meloku}"]`)).toHaveClass(/attacker/);
    const die = table.page.getByRole("button", { name: "Expand 2 copies of Beast" });
    await expect(die.locator("img")).toHaveAttribute("src", /^data:image\/png;base64,/);
    await die.tap();
    const spread = table.page.getByRole("region", { name: "Beast" });
    await expect(spread.locator("[data-set-card]")).toHaveCount(1);
    await expect(spread.locator(".copy-die img")).toHaveAttribute("src", /^data:image\/png;base64,/);
    await table.page.getByRole("button", { name: "Put back" }).click();
    // Plan permits reading the combat face. The board keeps every pick when I go back.
    const face = await table.page.locator(`[data-combat-card="${meloku}"]`).boundingBox();
    await table.click({ x: face.x + face.width / 2, y: face.y + 30 });
    await expect(table.page.locator(".inspector")).toContainText("Meloku");
    await expect(table.page.locator(".inspector .l-actions")).toHaveCount(0);
    await table.page.keyboard.press("Escape");
    await table.step(100);
    expect(await table.buttons()).toEqual(["Back to the board", "Attack (1)"]);
    await table.press("Back to the board");
    await expect(table.page.locator(".battle-focus")).toHaveCount(0);
    expect(await table.buttons()).toEqual(["All attack", "Clear", "Plan", "Attack (1)"]);
    expect(table.answers()).toEqual([]);
  });

  test("combat shows buffed and lowered P/T and keeps damage separate", async ({ table }) => {
    const s = snapshot("block");
    const buffed = idOf(s, "Meloku the Clouded Mirror");
    const lowered = find(s, "Marath", "Herd Baloth").id;
    const d = withDecision(s, null, (v) => {
      const cards = v.players.flatMap((p) => p.battlefield);
      Object.assign(cards.find((c) => c.id === buffed), { power: 3, toughness: 5 });
      Object.assign(cards.find((c) => c.id === lowered), { power: 3, toughness: 3 });
      v.phase = "COMBAT_DAMAGE";
      v.combat.blockers = [{ id: buffed, blocking: lowered }];
      v.combat.damage = [{ source: lowered, target: buffed, defender: "You", amount: 3 }];
    });
    await table.open(d);
    const buff = table.page.locator(`[data-combat-card="${buffed}"]`);
    const debuff = table.page.locator(`[data-combat-card="${lowered}"]`);
    await expect(buff.locator(".pt")).toHaveText("3/5");
    await expect(buff.locator(".pt")).toHaveCSS("color", "rgb(26, 106, 48)");
    await expect(debuff.locator(".pt")).toHaveText("3/3");
    await expect(debuff.locator(".pt")).toHaveCSS("color", "rgb(156, 31, 36)");
    await expect(buff.getByLabel("3 combat damage")).toHaveText("3");
  });

  test("tap a creature, then what it attacks; Attack (n) sends the picked options in order", async ({ table }) => {
    const s = snapshot("attack");
    await table.open(s);
    await expect.poll(() => table.buttons()).toEqual(["All attack", "No attack", "Auto"]);
    await table.tapCard(idOf(s, ATTACKERS[0]));
    expect(await table.page.locator(".l-ctx").innerText()).toContain("Meloku: tap what it attacks");
    await table.tapCard(idOf(s, ATTACKERS[1]));
    await table.tapPlate("ana");                                       // Marath: both go at him
    expect(await table.buttons()).toEqual(["All attack", "Clear", "Plan", "Attack (2)"]);
    expect(table.answers()).toEqual([]);
    await table.press("Attack (2)");
    expect((await table.answered(1))[0].answer).toEqual([1, 4]);
  });
  test("tapping an assigned creature takes it back and picks it up; a tap elsewhere puts it down unassigned", async ({ table }) => {
    const s = snapshot("attack");
    await table.open(s);
    const [a, , c] = ATTACKERS.map((n) => idOf(s, n));
    await table.tapCard(a); await table.tapCard(c); await table.tapPlate("ana");
    await table.tapCard(a);                                            // taken back, in hand again
    expect(await table.buttons()).toEqual(["All attack", "Clear", "Plan", "Attack (1)"]);
    await table.tap(await table.locate({ open: true }));               // not something to attack: put down
    expect(await table.page.locator(".l-ctx").count()).toBe(0);
    await table.press("Attack (1)");
    expect((await table.answered(1))[0].answer).toEqual([7]);
  });
  test("tapping an assigned creature and then another player moves it there", async ({ table }) => {
    const s = snapshot("attack");
    await table.open(s);
    const a = idOf(s, ATTACKERS[0]);
    await table.tapCard(a); await table.tapPlate("ana");
    await table.tapCard(a); await table.tapPlate("bo");                // Atraxa instead
    await table.press("Attack (1)");
    expect((await table.answered(1))[0].answer).toEqual([2]);
  });
  test("\"All attack\" picks up every creature for one tap on a target", async ({ table }) => {
    const s = snapshot("attack");
    await table.open(s);
    await table.press("All attack");
    expect(await table.buttons()).toEqual(["Clear", "No attack"]);
    await table.tapPlate("cy");                                        // Dack
    expect(await table.buttons()).toEqual(["Clear", "Plan", "Attack (4)"]);
    await table.press("Attack (4)");
    expect((await table.answered(1))[0].answer).toEqual([3, 6, 9, 12]);
  });
  test("Clear empties the picks; \"No attack\" sends []", async ({ table }) => {
    const s = snapshot("attack");
    await table.open(s);
    await table.tapCard(idOf(s, ATTACKERS[0])); await table.tapPlate("ana");
    await table.press("Clear");
    expect(await table.buttons()).toContain("No attack");
    await table.press("No attack");
    expect((await table.answered(1))[0].answer).toEqual([]);
  });
  test("dragging a creature onto a player's plate attacks that player; no card is carried", async ({ table }) => {
    const s = snapshot("attack"), { locate } = require("./harness.js");
    await table.open(s);
    const from = await locate(table.page, { card: idOf(s, ATTACKERS[1]) }), to = await locate(table.page, { plate: "cy" });
    const mouse = table.page.mouse;
    await mouse.move(from.x, from.y);
    await mouse.down();
    await mouse.move(to.x, to.y, { steps: 8 });
    await expect(table.page.locator(".fable-drag")).toHaveCount(0);    // its arc is guided, on the table
    await mouse.up();
    await table.step(100);
    expect(await table.buttons()).toContain("Attack (1)");
    await table.press("Attack (1)");
    expect((await table.answered(1))[0].answer).toEqual([6]);          // Master of Waves -> Dack
  });
  test("a stop merged with the attack: stated there, the pass and then the attack are sent marked stated", async ({ table }) => {
    const s = snapshot("attack");
    const refs = s.decision.refs, [a] = ATTACKERS.map((n) => idOf(s, n));
    const begin = withDecision(s, { kind: "play", prompt: "", options: ["pass"], refs: [{}], min: 1, max: 1, ahead: { kind: "attack", refs } }, (v) => {
      v.phase = "COMBAT_BEGIN";
      v.combat = { ordinal: 1, attackers: [], blockers: [] };
    });
    await table.open(begin);
    await table.tapCard(a); await table.tapPlate("ana");
    expect(await table.page.locator(".l-note").innerText()).toBe("Opponents may respond before you declare attackers");
    await table.press("Attack (1)");
    expect((await table.answered(1))[0]).toMatchObject({ answer: [1], stated: true });
    const pass = table.snapshot.decision;
    s.answer = { id: pass.id, key: keyOf(pass), attempt: 1, state: "applied" };
    s.view.combat = { ordinal: 1, attackers: [], blockers: [] };
    await table.push(s, { gen: table.snapshot.gen });                  // the engine asks for attackers
    await table.step(2500);
    expect((await table.answered(2))[1]).toMatchObject({ answer: [1], stated: true });
  });
  test("a drag the browser cancels picks nothing", async ({ table }) => {
    const s = snapshot("attack"), { locate } = require("./harness.js");
    await table.open(s);
    const from = await locate(table.page, { card: idOf(s, ATTACKERS[1]) }), to = await locate(table.page, { plate: "cy" });
    await table.cancelledTouchDrag(from, to.x - from.x, to.y - from.y);
    await table.quiet(300);
    expect(await table.buttons()).toContain("No attack");
    expect(table.answers()).toEqual([]);
  });
});

test.describe("block", () => {
  // Attackers: Marath (option column 1), Herd Baloth (2), a Beast (3). My blockers: Meloku, Master of Waves, Faerie Mastermind.
  const attackers = s => [find(s, "Marath", "Marath, Will of the Wild"), find(s, "Marath", "Herd Baloth"), find(s, "Marath", "Beast", 0)];
  // Meloku can only block the Beast (a single pairing); Master of Waves can block Marath or Baloth; Faerie only Baloth or the Beast.
  const pairs = s => {
    const [m, h, b] = attackers(s), mk = n => idOf(s, n);
    return [[mk("Meloku the Clouded Mirror"), b], [mk("Master of Waves"), m], [mk("Master of Waves"), h], [mk("Faerie Mastermind"), h], [mk("Faerie Mastermind"), b]];
  };
  const decide = s => withDecision(s, { kind: "block", prompt: "Declare blockers", options: pairs(s).map(() => "block"), refs: pairs(s).map(([c, a]) => ({ card: c, blocks: a.id })), min: 0, max: 99 });
  const mine = (s, n) => idOf(s, n);

  test("a blocker with a single legal pairing picks it with one tap", async ({ table }) => {
    const s = snapshot("block");
    await table.open(decide(s));
    await table.tapCard(mine(s, "Meloku the Clouded Mirror"));
    expect(await table.buttons()).toEqual(["Clear", "Block (1)", "Auto"]);
    await table.press("Block (1)");
    expect((await table.answered(1))[0].answer).toEqual([1]);
  });
  test("otherwise hold the blocker and tap the attacker it blocks", async ({ table }) => {
    const s = snapshot("block"), [m, h] = attackers(s);
    await table.open(decide(s));
    await table.tapCard(mine(s, "Master of Waves"));
    expect(await table.buttons()).toEqual(["Clear", "No blocks", "Auto"]);   // held, nothing picked yet
    expect(await table.page.locator(".l-ctx").innerText()).toContain("Master of Waves: tap an attacker");
    await table.tapCard(h.id);
    await table.tapCard(mine(s, "Meloku the Clouded Mirror"));
    expect(await table.buttons()).toContain("Block (2)");
    await table.press("Block (2)");
    expect((await table.answered(1))[0].answer).toEqual([3, 1]);
  });
  test("an illegal pair toasts and picks nothing", async ({ table }) => {
    const s = snapshot("block"), [m] = attackers(s);
    await table.open(decide(s));
    await table.tapCard(mine(s, "Faerie Mastermind"));                 // held: can block Baloth or the Beast
    await table.tapCard(m.id);                                         // not Marath
    expect(await table.toastText()).toBe("That creature can't block that attacker");
    expect(await table.buttons()).toContain("Clear");
    expect(await table.buttons()).not.toContain("Block (1)");
    expect(table.answers()).toEqual([]);
  });
  test("dragging a blocker onto the attacker it can block picks the pair; onto another toasts", async ({ table }) => {
    const { locate } = require("./harness.js");
    const s = snapshot("block"), [m, h] = attackers(s);
    await table.open(decide(s));
    const from = await locate(table.page, { card: mine(s, "Master of Waves") });
    await table.drag(from, await locate(table.page, { card: attackers(s)[2].id }));
    expect(await table.toastText()).toBe("It can't block that");
    await table.drag(await locate(table.page, { card: mine(s, "Master of Waves") }), await locate(table.page, { card: m.id }));
    await table.press("Block (1)");
    expect((await table.answered(1))[0].answer).toEqual([2]);
  });
  test("tapping a picked blocker takes it back; Clear and \"No blocks\"", async ({ table }) => {
    const s = snapshot("block");
    await table.open(decide(s));
    const meloku = mine(s, "Meloku the Clouded Mirror");
    const print = table.page.locator(`[data-combat-card="${meloku}"]`);
    await expect(print).toHaveCount(0);
    await table.tapCard(meloku);
    await expect(print).toHaveClass(/blocker/);
    await table.tapCard(meloku);
    await expect(print).toHaveCount(0);
    expect(await table.buttons()).toContain("No blocks");
    await table.press("No blocks");
    expect((await table.answered(1))[0].answer).toEqual([]);
  });
});

// A crowded fight: ten distinct creatures in one fight, gathered into the fight, where a summary of several may stand
// for some of them. A gesture must mean the card the player meant: a fighter keeps its own target, or the group it is
// drawn in opens (a sift) and the card is tapped there; nothing is committed before that.
test.describe("a crowded fight", () => {
  const NAMES = ["Incubation Druid", "Evolution Sage", "Hangarback Walker", "Ouroboroid", "Pollenbright Druid", "Kami of Whispered Hopes", "Evolution Witness", "Haywire Mite", "Rishkar, Peema Renegade", "Generous Patron"];
  const IDS = NAMES.map((_, i) => 300 + i);
  /** Ten distinct creatures (300..309) for `who`, cloned from Meloku, untapped. */
  const ten = (view, who) => {
    const proto = find({ view: STATES.block.view }, "You", "Meloku the Clouded Mirror");
    const p = view.players.find(x => x.name === who);
    p.battlefield.push(...NAMES.map((name, i) => Object.assign(JSON.parse(JSON.stringify(proto)), { id: IDS[i], name, owner: who, controller: who, tapped: false })));
  };
  /** Mean this card: on a sheet, its entry; on the table, its own target, or the group it is in, then the sifted card. */
  const choose = async (table, id, name) => {
    const sift = table.page.locator(".l-sift");
    if (await table.sheet().count()) return table.sheet().locator(".l-grid button").filter({ hasText: name }).first().click();
    const page = table.page;
    if (await page.locator(".battle-focus").count()) {
      if (!await page.locator(`[data-combat-card="${id}"]`).count()) {
        const pile = page.locator(".battle-focus .card-pile");
        for (const button of await pile.all()) {
          await button.click();
          await expect(page.locator("[data-card-set]")).toBeVisible();
          const print = page.locator(`[data-set-card="${id}"]`);
          if (await print.count()) {
            await table.step(320);
            await print.tap({ timeout: 5000 });
            await table.step(150);
            if (await sift.isVisible()) await table.press("Put back");
            return;
          }
          await table.press("Put back");
        }
      }
    }
    await table.tapCard(id);
    if (await sift.isVisible()) {
      expect(table.answers()).toEqual([]);                               // nothing committed while the choice is open
      await table.tap(await table.locate({ sifted: id }));
      expect(await sift.isVisible()).toBe(false);                       // chosen: the sift goes
      await table.step(1500);                                            // and its cards go back
    }
  };

  test("blocking a specific one of ten distinct attackers across sends that pair", async ({ table }) => {
    const s = snapshot("block");
    const s2 = withDecision(s, null, v => {
      ten(v, "Atraxa");
      v.active = "Atraxa";
      v.phase = "COMBAT_DECLARE_BLOCKERS";
      v.combat = { attackers: IDS.map(id => ({ id, defender: "You" })), blockers: [] };
    });
    const melo = idOf(s2, "Meloku the Clouded Mirror");
    const d = withDecision(s2, { kind: "block", prompt: "Declare blockers", options: IDS.map(() => "block"), refs: IDS.map(a => ({ card: melo, blocks: a })), min: 0, max: 10 });
    await table.open(d);
    await table.tapCard(melo);                                           // held: it can block any of the ten
    await choose(table, IDS[9], NAMES[9]);
    expect(await table.buttons()).toContain("Block (1)");
    await table.press("Block (1)");
    expect((await table.answered(1))[0].answer).toEqual([10]);
  });

  test("attacking a specific one of ten distinct planeswalkers across sends that attack", async ({ table }) => {
    const s = withDecision(snapshot("attack"), null, v => {
      const p = v.players.find(x => x.name === "Atraxa"), proto = find({ view: STATES.block.view }, "You", "Meloku the Clouded Mirror");
      p.battlefield.push(...IDS.map((id, i) => {
        const c = Object.assign(JSON.parse(JSON.stringify(proto)), { id, name: `Walker ${String.fromCharCode(65 + i)}`, type: "Legendary Planeswalker - Test", owner: "Atraxa", controller: "Atraxa", tapped: false, loyalty: 3 + i });
        delete c.power; delete c.toughness;
        return c;
      }));
    });
    const melo = idOf(s, "Meloku the Clouded Mirror");
    const to = ["Marath", "Atraxa", "Dack", ...IDS];
    await table.open(withDecision(s, { kind: "attack", prompt: "Declare attackers", options: to.map(t => `${melo} -> ${t}`), refs: to.map(t => ({ card: melo, to: t })), min: 0, max: 1 }));
    await table.tapCard(melo);                                         // the creature first
    await choose(table, IDS[4], "Walker E");                             // then what it attacks, whatever it is
    await table.press("Attack (1)");
    expect((await table.answered(1))[0].answer).toEqual([8]);
  });

  test("taking back a specific one of ten distinct attackers sends the other nine", async ({ table }) => {
    const s = withDecision(snapshot("attack"), null, v => { v.players[0].battlefield = v.players[0].battlefield.filter(c => !ATTACKERS.includes(c.name)); ten(v, "You"); });
    const defenders = ["Marath", "Atraxa", "Dack"];
    const refs = IDS.flatMap(card => defenders.map(to => ({ card, to })));
    await table.open(withDecision(s, { kind: "attack", prompt: "Declare attackers", options: refs.map(r => `${r.card} -> ${r.to}`), refs, min: 0, max: refs.length }));
    await table.press("All attack");
    await table.tapPlate("ana");                                       // all ten at Marath
    await table.step(2000);
    await choose(table, IDS[8], NAMES[8]);                               // Rishkar is taken back
    await table.tap(await table.locate({ open: true }));               // and put down: it stays home
    await table.press("Attack (9)");
    expect((await table.answered(1))[0].answer).toEqual(IDS.flatMap((_, i) => (i === 8 ? [] : [3 * i + 1])));
  });

  test("a spell's target among ten distinct attackers is the one chosen", { tag: "@cast" }, async ({ table }) => {
    const s = withDecision(snapshot("block"), null, v => {
      ten(v, "Atraxa");
      v.active = "Atraxa";
      v.phase = "COMBAT_DECLARE_BLOCKERS";
      v.combat = { blocksDeclared: true, attackers: IDS.map(id => ({ id, defender: "You" })), blockers: [] };
    });
    await table.open(withDecision(s, { kind: "targets", prompt: "target for Reality Shift (Reality Shift)", options: NAMES, refs: IDS.map(card => ({ card })), min: 1, max: 1 }));
    await choose(table, IDS[9], NAMES[9]);
    expect((await table.answered(1))[0].answer).toEqual([10]);
  });
});


test("a combat target on another opponent's page is chosen with the focus open", { tag: "@cast" }, async ({ table }) => {
  const s = snapshot("block");
  const target = find(s, "Dack", "Restoration Angel");
  s.view.combat.blocksDeclared = true;
  const d = withDecision(s, {
    kind: "targets", prompt: "Choose any target", options: [target.name, "Dack"],
    refs: [{ card: target.id }, { player: "Dack" }], min: 1, max: 1,
  });
  await table.open(d);
  await table.page.getByRole("button", { name: "View Dack's combat page" }).click();
  await expect(table.page.locator(".battle-focus")).toHaveAttribute("data-fable-page", "Dack");
  await expect(table.page.locator(`[data-combat-card="${target.id}"]`)).toBeVisible();
  await table.tapCard(target.id);
  expect((await table.answered(1))[0].answer).toEqual([1]);
});

const touchControl = async (table, selector) => {
  const box = await table.page.locator(selector).boundingBox();
  expect(box).not.toBeNull();
  await table.tap({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
};

for (const decision of ["target", "attack"]) {
  test(`graveyard set consumes real plate and table taps during ${decision === "attack" ? "an attack draft" : "a target decision"}`, async ({ table }) => {
    test.setTimeout(90_000);
    const s = snapshot(decision === "target" ? "main" : "attack");
    const d = decision === "target"
      ? { kind: "targets", prompt: "Choose one player", options: ["Dack"], refs: [{ player: "Dack" }], min: 1, max: 1 }
      : s.decision;
    await table.open(withDecision(s, d, (v) => {
      v.players.find((p) => p.name === "You").graveyard = [{ ...find(s, "You", ATTACKERS[0]), id: 9876 }];
    }));
    if (decision === "attack") await table.tapCard(idOf(s, ATTACKERS[0]));
    const putBack = table.page.getByRole("button", { name: "Put back" });
    const open = async () => {
      await touchControl(table, '[data-plate="You"] [data-zone="graveyard"]');
      await expect(putBack).toBeVisible();
    };
    await open();
    await touchControl(table, '[data-plate="Dack"]');
    expect(table.answers()).toEqual([]);
    if (decision === "attack") expect(await table.buttons()).not.toContain("Attack (1)");
    await expect(putBack).toBeHidden();
    await open();
    // The gutter stays outside the print even while it animates out of the graveyard.
    const gutter = await table.page.evaluate(() => ({ x: 10, y: innerHeight / 2 }));
    expect(await table.page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.id, gutter)).toBe("stage");
    await table.tap(gutter);
    expect(table.answers()).toEqual([]);
    await expect(putBack).toBeHidden();
    // The next ordinary tap still targets Dack or assigns the creature that is still held.
    await table.tapPlate("cy");
    if (decision === "attack") await table.press("Attack (1)");
    expect(await table.answered(1)).toMatchObject([{ answer: decision === "target" ? [1] : [3] }]);
  });
}

test("plate and blank taps close a plan’s card set without changing the attack picks", async ({ table }) => {
  const s = snapshot("attack");
  const chosen = idOf(s, ATTACKERS[0]);
  const d = withDecision(s, s.decision, (v) => {
    const marath = v.players.find((p) => p.name === "Marath");
    marath.battlefield.push(...Array.from({ length: 12 }, (_, i) => ({
      ...marath.battlefield.find((c) => c.name === "Herd Baloth"), id: 600 + i, name: `Creature ${i}`,
    })));
  });
  await table.open(d);
  await table.tapCard(chosen); await table.tapPlate("ana");
  await table.tapCard(idOf(s, ATTACKERS[1]));
  await table.press("Plan");
  const pile = table.page.locator('[data-fk="battle-pile:theirs"]');
  await pile.click();
  await table.step(320);
  const plate = await table.page.locator('[data-plate="Marath"]').boundingBox();
  expect(plate).not.toBeNull();
  await table.tap({ x: plate.x + plate.width / 2, y: plate.y + plate.height / 2 });
  expect(await table.buttons()).toContain("Attack (1)");
  await expect(table.page.getByRole("button", { name: "Put back" })).toBeHidden();
  await pile.click();
  await table.step(320);
  const blank = await table.page.evaluate(() => {
    const cards = [...document.querySelectorAll("[data-set-card]")].map((el) => el.getBoundingClientRect());
    const covers = (r, x, y) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
    for (let y = 8; y < innerHeight; y += 4) for (let x = 8; x < innerWidth; x += 4) {
      if (document.elementFromPoint(x, y)?.id !== "stage" || cards.some((r) => covers(r, x, y))) continue;
      if (window.__deckmaster.scene.pick(x, y)) return { x, y };
    }
    return null;
  });
  expect(blank).not.toBeNull();
  await table.tap(blank);
  expect(await table.buttons()).toContain("Attack (1)");
  await expect(table.page.getByRole("button", { name: "Put back" })).toBeHidden();
});

test("tapping overlapping stack prints reads the top spell", async ({ table }) => {
  const s = snapshot("block");
  const names = ["Snap", "Arcane Denial"];
  const d = withDecision(s, null, (v) => {
    v.combat.blocksDeclared = true;
    v.stack = names.map((name, i) => ({
      id: 800 + i, source: { id: 900 + i, name, type: "Instant", owner: "You", controller: "You" },
      controller: "You", spell: true, text: name, targets: [],
    }));
  });
  await table.open(d);
  const box = await table.page.locator('.fable-spell[data-combat-card="900"]').boundingBox();
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const front = await table.page.evaluate(({ x, y }) => {
    const spells = [...document.querySelectorAll(".fable-spell")];
    // Ask the browser for paint order at a point where both spell prints overlap.
    for (const el of spells) el.style.pointerEvents = "auto";
    const order = [...new Set(document.elementsFromPoint(x, y).flatMap((el) => el.closest(".fable-spell")?.dataset.combatCard ?? []))];
    for (const el of spells) el.style.pointerEvents = "";
    return order;
  }, point);
  expect(front).toEqual(["900", "901"]);
  await table.click(point);
  await expect(table.page.locator(".inspector")).toContainText("Snap");
});

test("a split attack stays on the board through submission and confirmation: no focus until blocks", async ({ table }) => {
  const s = snapshot("attack");
  await table.open(s);
  const first = idOf(s, ATTACKERS[0]), last = idOf(s, ATTACKERS[1]);
  await table.tapCard(first); await table.tapPlate("ana");
  await table.tapCard(last); await table.tapPlate("cy");
  const battle = table.page.locator(".battle-focus");
  table.hold = true;
  await table.press("Attack (2)");
  expect((await table.answered(1))[0].answer).toEqual([1, 6]);
  await expect(battle).toHaveCount(0);
  await table.release();
  const declared = (blockers) => withDecision(s, null, (v) => {
    v.combat = { ordinal: 1, blocksDeclared: blockers.length > 0, attackers: [{ id: first, defender: "Marath" }, { id: last, defender: "Dack" }], blockers };
    v.priority = "Dack";
    if (blockers.length) v.phase = "COMBAT_DECLARE_BLOCKERS";
  });
  await table.push(declared([]), { gen: table.snapshot.gen });
  await expect(battle).toHaveCount(0);
  // blocks are in: the focus opens on the outcome
  await table.push(declared([{ id: find(s, "Marath", "Herd Baloth").id, blocking: first }]), { gen: table.snapshot.gen });
  await expect(battle).toHaveCount(1);
  await expect(battle.locator(`.attacker[data-combat-card="${first}"]`)).toBeVisible();
});

test("chosen blockers stay in the fight while their answer is pending", async ({ table }) => {
  const s = snapshot("block");
  const meloku = idOf(s, "Meloku the Clouded Mirror");
  const d = { kind: "block", options: ["Meloku blocks"], refs: [{ card: meloku, blocks: s.view.combat.attackers[0].id }], min: 0, max: 1 };
  await table.open(withDecision(s, d));
  await table.tapCard(meloku);
  const print = table.page.locator(`.blocker[data-combat-card="${meloku}"]`);
  await expect(print).toBeVisible();
  table.hold = true;
  await table.press("Block (1)");
  expect(await table.answered(1)).toHaveLength(1);
  await expect(print).toBeVisible();
  await table.release();
  await expect(print).toBeVisible();
});
