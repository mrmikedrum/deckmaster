// Localize changes without scaling away small edits in the evidence.
const fs = require("node:fs");
const path = require("node:path");

const dataURL = file => `data:image/${file.endsWith(".png") ? "png" : "jpeg"};base64,${fs.readFileSync(file).toString("base64")}`;

async function imagePair(page, sources, out, image, { frames, grid } = {}) {
  const { crops, overview, different } = await page.evaluate(async ({ images, frames, grid }) => {
    const load = async src => {
      const image = new Image();
      image.src = src;
      await image.decode();
      return image;
    };
    const sheets = await Promise.all(images.map(load));
    const full = image => ({ x: 0, y: 0, w: image.width, h: image.height });
    const pixels = document.createElement("canvas");
    const read = pixels.getContext("2d", { willReadFrequently: true });
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    const block = 16, bar = 36, regionLimit = 4;
    const bounds = (a, b) => ({
      x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0),
      x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1),
      count: a.count + b.count,
    });
    const nearby = (a, b) => a.x0 <= b.x1 + block && b.x0 <= a.x1 + block &&
      a.y0 <= b.y1 + block && b.y0 <= a.y1 + block;
    let different = sheets[0].width !== sheets[1].width || sheets[0].height !== sheets[1].height;

    function regions(pictures, areas) {
      const w = Math.max(...areas.map(a => a.w)), h = Math.max(...areas.map(a => a.h));
      pixels.width = w;
      pixels.height = h;
      const [a, b] = pictures.map((picture, i) => {
        const { x, y, w, h } = areas[i];
        read.clearRect(0, 0, pixels.width, pixels.height);
        read.drawImage(picture, x, y, w, h, 0, 0, w, h);
        return read.getImageData(0, 0, pixels.width, pixels.height).data;
      });
      const found = [];
      for (let y0 = 0; y0 < h; y0 += block) {
        for (let x0 = 0; x0 < w; x0 += block) {
          let hit = { x0: Infinity, y0: Infinity, x1: 0, y1: 0, count: 0 };
          for (let y = y0; y < Math.min(h, y0 + block); y++) {
            for (let x = x0; x < Math.min(w, x0 + block); x++) {
              const i = (y * w + x) * 4;
              const delta = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]),
                Math.abs(a[i + 2] - b[i + 2]), Math.abs(a[i + 3] - b[i + 3]));
              different ||= delta > 0;
              if (delta < 28) continue;
              hit.x0 = Math.min(hit.x0, x);
              hit.y0 = Math.min(hit.y0, y);
              hit.x1 = Math.max(hit.x1, x + 1);
              hit.y1 = Math.max(hit.y1, y + 1);
              hit.count++;
            }
          }
          if (hit.count < 10) continue;
          for (let i = 0; i < found.length;) {
            if (nearby(hit, found[i])) {
              hit = bounds(hit, found.splice(i, 1)[0]);
              i = 0;
            } else i++;
          }
          found.push(hit);
        }
      }
      // Require a patch of high-contrast pixels to suppress isolated antialiasing and codec noise.
      return found.filter(r => r.count >= 32 && r.x1 - r.x0 >= 6 && r.y1 - r.y0 >= 6);
    }

    function pair(pictures, areas, marks, maxWidth = Infinity) {
      const widest = Math.max(...areas.map(a => a.w));
      const scale = Math.min(1, maxWidth / widest), width = Math.ceil(widest * scale);
      canvas.width = width * 2;
      canvas.height = bar + Math.ceil(Math.max(...areas.map(a => a.h)) * scale);
      ctx.fillStyle = "#18191b";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = "#fff";
      ctx.font = "bold 18px sans-serif";
      pictures.forEach((picture, i) => {
        const { x, y, w, h } = areas[i], offset = i * width;
        ctx.fillText(i ? "AFTER" : "BEFORE", offset + 14, 25);
        ctx.drawImage(picture, x, y, w, h, offset, bar, w * scale, h * scale);
        ctx.save();
        ctx.beginPath();
        ctx.rect(offset, bar, w * scale, h * scale);
        ctx.clip();
        for (const mark of marks[i]) {
          const left = offset + (mark.x0 - x) * scale, top = bar + (mark.y0 - y) * scale;
          const w = (mark.x1 - mark.x0) * scale, h = (mark.y1 - mark.y0) * scale;
          ctx.strokeStyle = "#18191b";
          ctx.lineWidth = 4;
          ctx.strokeRect(left, top, w, h);
          ctx.strokeStyle = "#ffdd55";
          ctx.lineWidth = 1.5;
          ctx.strokeRect(left, top, w, h);
        }
        ctx.restore();
      });
      return canvas.toDataURL("image/jpeg", maxWidth === Infinity ? 0.9 : 0.72).split(",")[1];
    }

    const tile = (sheet, i, side) => {
      // The recorder lays out 520 px tiles, 8 px gutters and a 24 px frame label.
      const stride = sheet.height / grid.rows[side];
      return { x: (i % 3) * 528, y: Math.floor(i / 3) * stride, w: 520, h: stride - 8 };
    };
    const units = [];
    if (frames?.length) {
      for (const { number, slots, sources } of frames) {
        const pictures = await Promise.all(sources.map(load));
        units.push({ number: `#${number}`, pictures, areas: pictures.map(full),
          tiles: sheets.map((sheet, i) => tile(sheet, slots[i], i)) });
      }
    } else if (grid) {
      for (const { number, slots } of grid.frames) {
        const areas = sheets.map((sheet, i) => {
          const t = tile(sheet, slots[i], i);
          return { ...t, y: t.y + 24, h: t.h - 24 };
        });
        units.push({ number, pictures: sheets, areas });
      }
    } else {
      units.push({ pictures: sheets, areas: sheets.map(full) });
    }

    const ranked = units.flatMap(unit => regions(unit.pictures, unit.areas).map(region => ({ unit, region })));
    ranked.sort((a, b) => b.region.count - a.region.count);
    const picks = [];
    for (const candidate of ranked) {
      const { unit, region: a } = candidate;
      // A persistent change only needs one crop across the sampled frames.
      const repeated = unit.number && picks.some(({ unit: other, region: b }) => {
        if (unit === other) return false;
        const overlap = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) *
          Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
        const largest = Math.max((a.x1 - a.x0) * (a.y1 - a.y0), (b.x1 - b.x0) * (b.y1 - b.y0));
        return overlap >= largest * 0.7;
      });
      if (!repeated) picks.push(candidate);
      if (picks.length === regionLimit) break;
    }
    const marks = [[], []];
    const crops = picks.map(({ unit, region }) => {
      const { x0, y0, x1, y1 } = region;
      const pad = unit.tiles ? 60 : unit.number ? 28 : 120;
      const outlines = unit.areas.map(({ x, y, w, h }, i) => {
        const t = unit.tiles?.[i] ?? { x, y, w, h };
        marks[i].push({
          x0: t.x + (x0 - 4) * t.w / w, y0: t.y + (y0 - 4) * t.h / h,
          x1: t.x + (x1 + 4) * t.w / w, y1: t.y + (y1 + 4) * t.h / h,
        });
        return { x0: x + x0 - 4, y0: y + y0 - 4, x1: x + x1 + 4, y1: y + y1 + 4 };
      });
      const areas = unit.areas.map(({ x, y, w, h }) => {
        const left = Math.min(w - 1, Math.max(0, x0 - pad)), top = Math.min(h - 1, Math.max(0, y0 - pad));
        return { x: x + left, y: y + top, w: Math.min(w, x1 + pad) - left, h: Math.min(h, y1 + pad) - top };
      });
      const [{ w, h }] = unit.areas;
      const position = [Math.round((x0 + x1) * 50 / w), Math.round((y0 + y1) * 50 / h)];
      return { jpeg: pair(unit.pictures, areas, outlines.map(mark => [mark])),
        frame: unit.number, position, region, area: areas[0] };
    });
    return { crops, different, overview: crops.length ? pair(sheets, sheets.map(full), marks, 1210) : null };
  }, { images: sources.map(dataURL), frames: frames?.map(f => ({ ...f, sources: f.sources.map(dataURL) })), grid });

  const save = (file, jpeg) => {
    const dest = path.join(out, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, Buffer.from(jpeg, "base64"));
  };
  if (overview) save(image, overview);
  return {
    image: overview ? image : undefined,
    pixelOnly: different && !overview,
    crops: crops.map(({ jpeg, ...crop }, i) => {
      const file = image.replace(/\.jpg$/, `-crop-${i + 1}.jpg`);
      save(file, jpeg);
      return { ...crop, file };
    }),
  };
}

module.exports = { dataURL, imagePair };
