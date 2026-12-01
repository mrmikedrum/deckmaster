// Record the copy-pile prototype on the built client. From game/: npm run build && node tools/copies-prototype.js <outdir>
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");
const { locate } = require("./behaviour/locate.js");
const { AUDIT } = require("./scene-audit.js");

const out = path.resolve(process.argv[2] || "../.deckmaster/review/copies-indicator/v3");
const dist = path.resolve(__dirname, "../client/dist");
const cache = path.resolve(__dirname, "../../.deckmaster/cache/cards");
const designs = ["today", "stock"];
const names = { today: "Before · main", stock: "After · flat stack + numbered dice" };
const viewport = { width: 1210, height: 834 };
const origin = "http://deckmaster.test/";
const clip = require("./clips.js").find((clip) => clip.name === "game");
const turn15 = clip.beats.find((beat) => beat.label === "turn 15").push;
const tokens = structuredClone(turn15);
const kinds = [["Beast", 12, 2], ["Thopter", 2, 3], ["Incubator", 12, 2]];
let next = 9100;
const source = new Map(tokens.view.players.flatMap((p) => p.battlefield).filter((c) => c.token).map((c) => [c.name, c]));
const ownCreatures = new Set(["Master of Waves", "Meloku the Clouded Mirror", "Whirler Rogue"]);
for (const player of tokens.view.players) {
  // On the synthetic board leave two places in my field for ready and spent Incubators.
  player.battlefield = player.battlefield.filter((c) => !c.token &&
    (player.name !== tokens.view.me || c.commander || c.type.startsWith("Land") || ownCreatures.has(c.name)));
}
for (const [name, ready, tapped] of kinds) {
  // My field has room for the artifact stacks. An opponent's crowded works row can fold them into a mixed pile.
  const owner = name === "Incubator" ? tokens.view.me : source.get(name).owner;
  const player = tokens.view.players.find((p) => p.name === owner);
  for (let i = 0; i < ready + tapped; i++) {
    player.battlefield.push({ ...source.get(name), id: next++, owner, controller: owner, tapped: i >= ready });
  }
}

const ext = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css", ".jpg": "image/jpeg", ".png": "image/png", ".woff2": "font/woff2", ".webp": "image/webp", ".json": "application/json" };

async function open(context, board, design) {
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route(origin + "**", async (route) => {
    const url = new URL(route.request().url());
    const file = url.pathname;
    if (file === "/fixture.json")
      return route.fulfill({ json: { catalog: clip.catalog, envelopes: [board], reply: { t: "queued" } } });
    if (file.startsWith("/api/")) throw new Error("Fixture page contacted the bridge");
    const isCard = file.startsWith("/cache/");
    const local = isCard ? path.join(cache, file.slice("/cache/".length)) : path.join(dist, file === "/" ? "index.html" : file);
    if (!fs.existsSync(local)) return route.fulfill({ status: 404, body: "missing " + file });
    return route.fulfill({ path: local, contentType: ext[path.extname(local)] || "application/octet-stream" });
  });
  await page.goto(origin + "?script=fixture.json" + (design === "today" ? "" : "&copies=" + design));
  await page.waitForFunction(() => window.__deckmaster?.seats().length > 0);
  await page.evaluate(async () => {
    await window.__deckmaster.ready;
    await window.__deckmaster.art.preload([]);
  });
  await page.waitForFunction(() => window.__deckmaster.settled(), null, { timeout: 60_000 });
  return { page, errors };
}

function diceBoard(beasts, thopters, incubators) {
  const board = structuredClone(tokens);
  let id = 12000;
  for (const [name, count] of [["Beast", beasts], ["Thopter", thopters], ["Incubator", incubators]]) {
    const owner = name === "Incubator" ? board.view.me : source.get(name).owner;
    const p = board.view.players.find((p) => p.name === owner);
    p.battlefield = p.battlefield.filter((c) => c.name !== name || c.tapped);
    for (let i = 0; i < count; i++) p.battlefield.push({ ...source.get(name), id: id++, owner, controller: owner, tapped: false });
  }
  return board;
}

function groups() {
  const dm = window.__deckmaster;
  const faces = dm.scene.faces();
  return [...dm.plan().seats.values()].flatMap(({ units, seat }) => units.flatMap((unit) => {
    if (unit.kind !== "pile" || unit.mixed || unit.members.length < 2 || !faces[unit.id]?.visible) return [];
    const members = unit.members.map((id) => dm.card(id));
    const face = faces[unit.id];
    return [{ id: unit.id, top: unit.top, seat, name: members[0].name, count: members.length,
      tapped: members.filter((c) => c.tapped).length, standing: face.standing, quad: face.quad }];
  }));
}

const key = (group) => [group.seat, group.name, group.count, group.tapped].join("-").toLowerCase().replace(/[^a-z0-9]+/g, "-");
const caption = (g) => `${g.name} ×${g.count} · ${g.seat} · ${g.standing ? "standing" : "lying"}${g.tapped ? ` · ${g.tapped} tapped` : ""}`;
const escape = (text) => String(text).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

async function record(context, board, fixture, design) {
  const { page, errors } = await open(context, board, design);
  try {
    const piles = await page.evaluate(groups);
    assert(piles.length > 0, "No copy piles on " + fixture);
    const standing = piles.find((g) => g.standing && g.name === "Beast" && g.count >= 12);
    const lying = piles.find((g) => !g.standing && g.name === "Incubator" && g.count >= 12);
    const small = fixture === "tokens" ? piles.some((g) => g.count === 2)
      : fixture !== "turn-15" || piles.some((g) => g.count === 2 && g.tapped === 2);
    assert(small && (fixture !== "tokens" || (standing && lying)),
      "Missing representative groups: " + piles.map(caption).join(" | "));
    const frame = await page.screenshot({ path: path.join(out, "stills", `${fixture}-${design}.png`) });
    // Crop the same captured pixels. Leave room for the count strip and stepped card edges.
    const crops = await page.evaluate(async ({ data, piles }) => {
      const img = new Image();
      img.src = "data:image/png;base64," + data;
      await img.decode();
      return piles.map(({ quad }) => {
        const xs = quad.map(([x]) => x * 2), ys = quad.map(([, y]) => y * 2);
        const l = Math.max(0, Math.floor(Math.min(...xs)) - 42), t = Math.max(0, Math.floor(Math.min(...ys)) - 100);
        const r = Math.min(img.width, Math.ceil(Math.max(...xs)) + 42), b = Math.min(img.height, Math.ceil(Math.max(...ys)) + 66);
        const canvas = document.createElement("canvas");
        canvas.width = r - l;
        canvas.height = b - t;
        canvas.getContext("2d").drawImage(img, l, t, r - l, b - t, 0, 0, r - l, b - t);
        return canvas.toDataURL("image/png").split(",")[1];
      });
    }, { data: frame.toString("base64"), piles });
    piles.forEach((g, i) => fs.writeFileSync(path.join(out, "crops", `${fixture}-${design}-${key(g)}.png`), Buffer.from(crops[i], "base64")));

    if (fixture.startsWith("dice-")) {
      assert.deepEqual(errors, []);
      return { piles };
    }
    const metrics = await page.evaluate(AUDIT, 4);
    const gpu = await page.evaluate(async () => {
      // Compare settled frames without charging one design for a coincidental shadow refresh.
      for (let i = 0; i < 2; i++) {
        window.__deckmaster.redraw();
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      }
      return window.__deckmaster.scene.stats();
    });
    for (const pile of piles) await locate(page, { card: pile.top });
    if (fixture === "tokens") {
      for (const sample of [standing, lying]) {
        const at = await locate(page, { card: sample.top });
        await page.touchscreen.tap(at.x, at.y);
        await page.waitForFunction(() => window.__deckmaster.scene.inspect()?.pieces.some((p) => p.id.startsWith("sift:")));
        await page.keyboard.press("Escape");
        await page.waitForFunction(() => !window.__deckmaster.scene.inspect()?.pieces.some((p) => p.id.startsWith("sift:")));
        await page.waitForFunction(() => window.__deckmaster.settled());
      }
    }
    assert.deepEqual(errors, []);
    console.log(fixture, design, piles.map(caption).join(" | "));
    return { piles, metrics, gpu };
  } finally {
    await page.close();
  }
}

async function writeSheets(browser, fixture, records) {
  const title = fixture === "turn-15" ? "Turn 15 · recorded board fixture" : "Token-heavy · 33 tokens, 7 tapped";
  const widths = "repeat(2, minmax(0, 1fr))";
  const columns = `<div class="grid header">${designs.map((d) => `<b>${names[d]}</b>`).join("")}</div>`;
  const boards = `<div class="grid">${designs.map((d) => {
    const file = `stills/${fixture}-${d}.png`;
    return `<a href="${file}"><img src="${file}" alt="${names[d]} full board"></a>`;
  }).join("")}</div>`;
  const rows = records.today.piles.map((g) => `<section><h2>${escape(caption(g))}</h2><div class="grid crops">${designs.map((d) => {
    const file = `crops/${fixture}-${d}-${key(g)}.png`;
    return `<a href="${file}"><img src="${file}" alt="${names[d]} · ${escape(caption(g))}"></a>`;
  }).join("")}</div></section>`).join("");
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><title>${title}</title>
<style>
body{background:#201915;color:#f2e4ce;font:16px system-ui;margin:28px;min-width:950px}
h1{margin:0 0 6px}h2{font-size:1em;margin:0 0 9px}p{color:#dfc7a6}.grid{display:grid;grid-template-columns:${widths};gap:12px}
.header{position:sticky;top:0;padding:12px 0;background:#201915;z-index:1}
a{color:#f4d698}img{display:block;border-radius:4px}.grid:not(.crops) img{max-width:100%}.crops img{margin:auto}section{padding:15px 0;border-top:1px solid #654a37}
</style><h1>${title}</h1><p>1210 × 834 CSS px at 2× · crops at native pixels · click a board for the original · <a href="${fixture === "turn-15" ? "tokens" : "turn-15"}.html">Other board</a></p>${columns}${boards}${rows}</html>`;
  await writeSheet(browser, fixture, html);
}

async function writeSheet(browser, fixture, html) {
  fs.writeFileSync(path.join(out, fixture + ".html"), html);
  const sheet = await browser.newPage({ viewport: { width: 1060, height: 1000 } });
  try {
    await sheet.route(origin + "**", (route) => {
      const file = path.join(out, new URL(route.request().url()).pathname);
      return route.fulfill({ path: file, contentType: ext[path.extname(file)] });
    });
    await sheet.goto(origin + fixture + ".html");
    await sheet.screenshot({ path: path.join(out, fixture + ".png"), fullPage: true });
  } finally {
    await sheet.close();
  }
}

async function main() {
  fs.mkdirSync(path.join(out, "stills"), { recursive: true });
  fs.mkdirSync(path.join(out, "crops"), { recursive: true });
  const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--disable-gpu-rasterization"] });
  try {
    const context = await browser.newContext({ viewport, deviceScaleFactor: 2, hasTouch: true, reducedMotion: "reduce" });
    const results = {}, coverage = [];
    for (const [fixture, board] of [["tokens", tokens], ["turn-15", turn15]]) {
      const records = results[fixture] = {};
      for (const design of designs) records[design] = await record(context, board, fixture, design);
      for (const design of designs) {
        const today = records.today;
        assert.deepEqual(records[design].piles.map(key), today.piles.map(key));
        for (const g of records[design].piles) {
          assert(records[design].metrics.pieces[g.id].tapSquare >= 44, `${fixture}/${design}/${g.name} tap target below 44 px`);
        }
        for (const [id, p] of Object.entries(records[design].metrics.pieces)) {
          const base = today.metrics.pieces[id];
          assert.equal(p.tapSquare, base.tapSquare, `${fixture}/${design}/${id} tap target`);
          for (const [strip, limit] of Object.entries({ face: 33, name: 20, foot: 20 })) {
            if (p.cover?.[strip] > limit && base.cover?.[strip] <= limit)
              coverage.push(`${fixture}/${design}/${p.names[0]} adds ${p.cover[strip]}% ${strip} cover`);
          }
        }
      }
      await writeSheets(browser, fixture, records);
    }
    fs.writeFileSync(path.join(out, "measurements.json"), JSON.stringify(results, null, 2) + "\n");
    const samples = { tokens: results.tokens.stock, "dice-a": await record(context, diceBoard(7, 20, 123), "dice-a", "stock"),
      "dice-b": await record(context, diceBoard(6, 10, 42), "dice-b", "stock") };
    const rows = [["d6", 2, 6], ["d10", 7, 10], ["d20", 12, 20], ["Paired d10", 42, 123]].map(([name, ...counts]) => {
      return `<section><h2>${name}</h2><div class="row">${counts.map((count) => {
        const match = Object.entries(samples).find(([, rec]) => rec.piles.some((g) => g.count === count));
        assert(match, "Missing dice sample " + count);
        const [fixture, rec] = match;
        const g = rec.piles.find((g) => g.count === count);
        const png = `crops/${fixture}-stock-${key(g)}.png`;
        return `<figure><img src="${png}" alt="${name} showing ${count}"><figcaption>${count}</figcaption></figure>`;
      }).join("")}</div></section>`;
    }).join("");
    await writeSheet(browser, "dice", `<!doctype html><html lang="en"><meta charset="utf-8"><title>Numbered dice</title>
<style>body{margin:28px;background:#201915;color:#f2e4ce;font:16px system-ui}.row{display:grid;grid-template-columns:1fr 1fr}figure{margin:0 auto 12px}figcaption{text-align:center;padding:8px}section{border-top:1px solid #654a37}</style>
<h1>Numbered dice · native 2× crops</h1>${rows}</html>`);
    // Only the close-ups from these two auxiliary boards are deliverables.
    for (const f of ["dice-a", "dice-b"]) fs.unlinkSync(path.join(out, "stills", f + "-stock.png"));
    assert.equal(coverage.length, 0, coverage.join("\n"));
  } finally {
    await browser.close();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
