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

async function drawPair(page, dir, width, height, rectangles) {
  return Promise.all(rectangles.map(async (rects, i) => {
    const png = await page.evaluate(({ width, height, rects }) => {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = "#fff";
      for (const rect of rects) ctx.fillRect(...rect);
      return canvas.toDataURL().split(",")[1];
    }, { width, height, rects });
    const file = path.join(dir, `drawing-${i}.png`);
    fs.writeFileSync(file, Buffer.from(png, "base64"));
    return file;
  }));
}

test("a 10 px icon swap survives while scattered high-contrast pixels stay pixel-only", async ({ page }) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "look-compare-icon-"));
  try {
    const minus = [27, 36, 10, 2];
    const dots = Array.from({ length: 16 }, (_, i) => [12 + 3 * (i % 4), 12 + 3 * Math.floor(i / 4), 1, 1]);
    const [before, after, scattered] = await drawPair(page, dir, 320, 320,
      [[minus], [minus, [31, 32, 2, 10]], [minus, ...dots]]);
    const result = await imagePair(page, [before, after], dir, "icon.jpg");
    assert.equal(result.crops.length, 1);
    assert.deepEqual(result.crops[0].region, { x0: 31, y0: 32, x1: 33, y1: 42, count: 16 });
    const noise = await imagePair(page, [before, scattered], dir, "scattered.jpg");
    assert.equal(noise.pixelOnly, true);
    assert.deepEqual(noise.crops, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a patch near the top of a review tile registers outside the label mask", async ({ page }) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "look-compare-tile-"));
  try {
    const stamp = [528, 0, 150, 24], patch = [528 + 240, 5, 24, 14];
    const [before, after, labelOnly] = await drawPair(page, dir, 1576, 368, [[], [stamp, patch], [stamp]]);
    const options = { grid: { rows: [1, 1], frames: [{ number: "#1", slots: [1, 1] }] } };
    const result = await imagePair(page, [before, after], dir, "tile.jpg", options);
    assert.equal(result.crops.length, 1);
    assert.deepEqual(result.crops[0].region, { x0: 240, y0: 5, x1: 264, y1: 19, count: 336 });
    const masked = await imagePair(page, [before, labelOnly], dir, "stamp.jpg", options);
    assert.deepEqual(masked.crops, []);
    assert.equal(masked.pixelOnly, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
