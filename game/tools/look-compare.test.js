const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { chromium } = require("playwright");
const { imagePair, packetPairs, pushEvidence } = require("./look-compare.js");

function temporary(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "look-compare-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("a one-word edit changes a full-size still while small channel shifts do not", async (t) => {
  const dir = temporary(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const [before, after, faint] = await Promise.all([
    ["Pass", "#ffffff"], ["Play", "#ffffff"], ["Pass", "#f8f8f8"],
  ].map(async ([word, color]) => {
    const png = await page.evaluate(({ word, color }) => {
      const canvas = document.createElement("canvas");
      canvas.width = 2420;
      canvas.height = 1668;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#222222";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = color;
      ctx.font = "24px sans-serif";
      ctx.fillText(word, 60, 60);
      return canvas.toDataURL().split(",")[1];
    }, { word, color });
    const file = path.join(dir, `${word}-${color.slice(1)}.png`);
    fs.writeFileSync(file, Buffer.from(png, "base64"));
    return file;
  }));

  const dest = path.join(dir, "pair.jpg");
  assert.equal(await imagePair(page, before, after, dest), true);
  assert.equal(await imagePair(page, before, faint, dest), false);
});

test("packet inventories report missing stills, clips, and review sheets with the side", (t) => {
  const dir = temporary(t);
  const dirs = ["left", "right"].map(side => path.join(dir, side));
  const clip = { name: "combat", viewport: [1210, 834], review: "motion/combat/review/packet.md" };
  const empty = { stills: [], clips: [] };
  const recorded = { stills: [], clips: [clip] };
  assert.throws(() => packetPairs(dirs, { ...empty, stills: ["turn.png"] }, empty), /Still turn\.png is missing from AFTER/);
  assert.throws(() => packetPairs(dirs, empty, recorded), /Clip combat is missing from BEFORE/);
  for (const side of dirs) fs.mkdirSync(path.join(side, path.dirname(clip.review)), { recursive: true });
  fs.writeFileSync(path.join(dirs[1], path.dirname(clip.review), "b1-screen.jpg"), "");
  assert.throws(() => packetPairs(dirs, recorded, recorded), /Review sheet for combat b1-screen\.jpg is missing from BEFORE/);
});

test("a lost push race rebuilds the evidence commit on the new tip", () => {
  const parents = [];
  const pushes = [];
  const git = (command, ...args) => {
    if (command === "ls-remote") return pushes.length ? "winner\trefs/heads/look-evidence" : "";
    if (command === "commit-tree") {
      parents.push(args.includes("-p") ? args[args.indexOf("-p") + 1] : null);
      return `evidence${parents.length}`;
    }
    if (command === "push") {
      pushes.push(args);
      if (pushes.length === 1) throw new Error("non-fast-forward");
    }
    if (command === "write-tree") return "tree";
  };
  assert.equal(pushEvidence(git, "pr35/id", "35"), "evidence2");
  assert.deepEqual(parents, [null, "winner"]);
  assert.deepEqual(pushes, [
    ["origin", "evidence1:refs/heads/look-evidence"],
    ["origin", "evidence2:refs/heads/look-evidence"],
  ]);
});
