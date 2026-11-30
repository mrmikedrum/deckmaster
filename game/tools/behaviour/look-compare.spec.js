const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("@playwright/test");
const { dataURL, imagePair } = require("../look-images.js");

test("a 24 px label edit appears in one native-size crop while faint shifts stay pixel-only", async ({ page }) => {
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

    const result = await imagePair(page, [before, after], dir, "pair.jpg");
    assert.equal(result.crops.length, 1);
    const [{ area, file }] = result.crops;
    assert.ok(area.x <= 60 && area.x + area.w >= 115 && area.y <= 32 && area.y + area.h >= 67,
      "the crop contains the full 24 px label");
    assert.ok(area.w < 400 && area.h < 400, "the crop isolates the label");
    const dimensions = await page.evaluate(async src => {
      const image = new Image();
      image.src = src;
      await image.decode();
      return [image.naturalWidth, image.naturalHeight];
    }, dataURL(path.join(dir, file)));
    assert.deepEqual(dimensions, [2 * area.w, area.h + 36]);

    const noise = await imagePair(page, [before, faint], dir, "faint.jpg");
    assert.equal(noise.pixelOnly, true);
    assert.deepEqual(noise.crops, []);
    assert.ok(!fs.existsSync(path.join(dir, "faint.jpg")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
