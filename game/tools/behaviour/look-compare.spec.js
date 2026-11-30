const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("@playwright/test");
const { imagePair } = require("../look-compare.js");

test("a one-word edit changes a full-size still while small channel shifts do not", async ({ page }) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "look-compare-label-"));
  try {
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
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
