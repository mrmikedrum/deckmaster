// Localize changes without scaling away small edits in the evidence.
const fs = require("node:fs");
const path = require("node:path");
const { REVIEW_LABEL } = require("./packet.js");

const dataURL = file => `data:image/${file.endsWith(".png") ? "png" : "jpeg"};base64,${fs.readFileSync(file).toString("base64")}`;

async function imagePair(page, sources, out, image, { frames, grid } = {}) {
  const { crops, overview, different } = await page.evaluate(async ({ images, frames, grid, label }) => {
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

    function regions(pictures, areas, maskLabel) {
      const w = Math.max(...areas.map(a => a.w)), h = Math.max(...areas.map(a => a.h));
      pixels.width = w;
      pixels.height = h;
      const [a, b] = pictures.map((picture, i) => {
        const { x, y, w, h } = areas[i];
        read.clearRect(0, 0, pixels.width, pixels.height);
        read.drawImage(picture, x, y, w, h, 0, 0, w, h);
        return read.getImageData(0, 0, pixels.width, pixels.height).data;
      });
      const changed = new Uint8Array(w * h);
      for (let y = 0; y < h; y++) {
        for (let x = maskLabel && y < label.height ? label.width : 0; x < w; x++) {
          const i = (y * w + x) * 4;
          const delta = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]),
            Math.abs(a[i + 2] - b[i + 2]), Math.abs(a[i + 3] - b[i + 3]));
          different ||= delta > 0;
          changed[y * w + x] = delta >= 64 ? 2 : delta >= 28 ? 1 : 0;
        }
      }

      const found = [];
      // Filter individual connected patches before merging nearby changes, so isolated pixels cannot add up.
      for (let start = 0; start < changed.length; start++) {
        if (!changed[start]) continue;
        let hit = { x0: Infinity, y0: Infinity, x1: 0, y1: 0, count: 0 };
        let strong = 0;
        const pending = [];
        const visit = i => {
          if (!changed[i]) return;
          strong += changed[i] === 2;
          changed[i] = 0;
          pending.push(i);
        };
        visit(start);
        while (pending.length) {
          const pixel = pending.pop(), x = pixel % w, y = Math.floor(pixel / w);
          hit.x0 = Math.min(hit.x0, x);
          hit.y0 = Math.min(hit.y0, y);
          hit.x1 = Math.max(hit.x1, x + 1);
          hit.y1 = Math.max(hit.y1, y + 1);
          hit.count++;
          for (let yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1); yy++) {
            for (let xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) visit(yy * w + xx);
          }
        }
        const width = hit.x1 - hit.x0, height = hit.y1 - hit.y0;
        const visibleStroke = strong >= 8 && strong * 4 >= width * height;
        if (!visibleStroke && (hit.count < 32 || width < 6 || height < 6)) continue;
        for (let i = 0; i < found.length;) {
          if (nearby(hit, found[i])) {
            hit = bounds(hit, found.splice(i, 1)[0]);
            i = 0;
          } else i++;
        }
        found.push(hit);
      }
      return found;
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
      // The recorder lays out 520 px tiles with 8 px gutters.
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
        const areas = sheets.map((sheet, i) => tile(sheet, slots[i], i));
        units.push({ number, pictures: sheets, areas, maskLabel: true });
      }
    } else {
      units.push({ pictures: sheets, areas: sheets.map(full) });
    }

    const ranked = units.flatMap(unit => regions(unit.pictures, unit.areas, unit.maskLabel).map(region => ({ unit, region })));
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
  }, { images: sources.map(dataURL), frames: frames?.map(f => ({ ...f, sources: f.sources.map(dataURL) })), grid, label: REVIEW_LABEL });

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
