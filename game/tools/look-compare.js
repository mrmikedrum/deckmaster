// Build review evidence from two recorded look rounds without running the game.
const fs = require("node:fs");
const { randomBytes } = require("node:crypto");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
const { chromium } = require("playwright");
const { dataURL, imagePair } = require("./look-images.js");
const { reviewFrames } = require("./packet.js");

const REPO = path.resolve(__dirname, "../..");
const ROOT = path.join(REPO, ".deckmaster/look");
const NAME = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;
const SAFE_PATH = /^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9]+)?$/;
const PUBLISH_LIMIT = 5 * 1024 * 1024;
const VIDEO_LIMIT = 650_000;

function run(command, args, options) {
  return execFileSync(command, args, { cwd: REPO, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], ...options }).trim();
}

function requireMatching(before, after, kind) {
  const left = new Set(before), right = new Set(after);
  for (const name of left) {
    if (!right.has(name)) throw new Error(`${kind} ${name} is missing from AFTER`);
  }
  for (const name of right) {
    if (!left.has(name)) throw new Error(`${kind} ${name} is missing from BEFORE`);
  }
}

function packetPath(dir, file) {
  if (typeof file !== "string" || !SAFE_PATH.test(file)) throw new Error("Invalid path in look packet");
  return path.join(dir, file);
}

function requireFile(dir, file, side) {
  const full = packetPath(dir, file);
  if (!fs.statSync(full, { throwIfNoEntry: false })?.isFile()) throw new Error(`${file} is missing from ${side}`);
  return full;
}

function reviewSheets(dir, clip, side) {
  const review = path.dirname(clip.review);
  const full = packetPath(dir, review);
  if (!fs.statSync(full, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`${review} is missing from ${side}`);
  return fs.readdirSync(full, { withFileTypes: true })
    .filter(entry => entry.isFile() || entry.isSymbolicLink())
    .map(entry => entry.name)
    .filter(file => /^[a-zA-Z0-9_-]+\.jpg$/.test(file))
    .sort();
}

function clipInput(dir, clip, side) {
  if (clip.video) return ["-i", requireFile(dir, clip.video, side)];
  if (clip.frames) {
    requireFile(dir, `${clip.frames}/000.jpg`, side);
    return ["-framerate", String(clip.fps), "-i", path.join(packetPath(dir, clip.frames), "%03d.jpg")];
  }
  return null;
}

function packetPairs(dirs, base, next) {
  requireMatching(base.stills, next.stills, "Still");
  requireMatching(base.clips.map(clip => clip.name), next.clips.map(clip => clip.name), "Clip");
  const sides = ["BEFORE", "AFTER"];
  const images = base.stills.map(file => {
    if (!file.endsWith(".png")) throw new Error("Expected a PNG still in look packet");
    return { file, sources: dirs.map((dir, i) => requireFile(dir, file, sides[i])) };
  });
  const clips = base.clips.map(left => {
    const name = left.name;
    if (!NAME.test(name)) throw new Error("Invalid clip name in look packet");
    const right = next.clips.find(clip => clip.name === name);
    const reviews = [left, right].map((clip, i) => reviewSheets(dirs[i], clip, sides[i]));
    requireMatching(...reviews, `Review sheet for ${name}`);
    const comparable = JSON.stringify(left.viewport) === JSON.stringify(right.viewport);
    for (const sheet of reviews[0]) {
      const sources = [left, right].map((clip, i) =>
        requireFile(dirs[i], `${path.dirname(clip.review)}/${sheet}`, sides[i]));
      if (comparable) images.push({ file: `motion/${name}/review/${sheet}`, sources, clip: name, sheet });
    }
    const inputs = [left, right].map((clip, i) => clipInput(dirs[i], clip, sides[i]));
    if (Boolean(inputs[0]) !== Boolean(inputs[1])) {
      throw new Error(`Clip source for ${name} is missing from ${inputs[0] ? "AFTER" : "BEFORE"}`);
    }
    const tracks = [left, right].map((clip, i) => {
      const file = packetPath(dirs[i], path.join(path.dirname(path.dirname(clip.review)), "track.json"));
      return fs.existsSync(file) ? reviewFrames(JSON.parse(fs.readFileSync(file, "utf8"))) : null;
    });
    return { name, comparable, inputs, tracks };
  });
  return { images, clips };
}

function ffmpeg(args) {
  return run("ffmpeg", ["-nostdin", "-y", "-loglevel", "error", "-filter_complex_threads", "2", ...args]);
}

function extractFrames(clip, dir) {
  return clip.inputs.map((input, i) => {
    if (input.length > 2) return path.dirname(input.at(-1));
    const dest = path.join(dir, `${clip.name}-${i}`);
    fs.mkdirSync(dest);
    ffmpeg([...input, "-q:v", "2", "-start_number", "0", path.join(dest, "%03d.jpg")]);
    return dest;
  });
}

const frameFiles = (dirs, number) => dirs.map(dir => path.join(dir, `${String(number).padStart(3, "0")}.jpg`));

function sheetGrid(clip, beat) {
  const lists = clip.tracks.map(track => track?.[beat]);
  if (lists.some(list => !list?.length)) return null;
  const aligned = lists[0].filter(n => lists[1].includes(n));
  return {
    rows: lists.map(list => Math.ceil(list.length / 3)),
    frames: aligned.map(n => ({ number: `#${n}`, slots: lists.map(list => list.indexOf(n)) })),
  };
}

function compareVideo(name, inputs, area, out) {
  const video = `motion/${name}/clip.mp4`, mp4 = path.join(out, video);
  fs.mkdirSync(path.dirname(mp4), { recursive: true });
  const crop = `crop=${area.w}:${area.h}:${area.x}:${area.y}:exact=1`;
  const label = text => `${crop},pad=ceil(iw/2)*2:ceil(ih/2)*2+36:0:36:color=0x18191b,drawtext=text=${text}:x=14:y=9:fontsize=18:fontcolor=white,setsar=1`;
  for (const width of [Infinity, 1280, 960, 640, 480, 320]) {
    const scale = Number.isFinite(width) ? `,scale=w='min(iw,${width})':h=-2` : "";
    const graph = `[0:v]${label("BEFORE")}[l];[1:v]${label("AFTER")}[r];[l][r]hstack${scale}`;
    for (const crf of [30, 38, 46]) {
      ffmpeg([...inputs.flat(), "-filter_complex", graph, "-c:v", "libx264", "-crf", String(crf),
        "-pix_fmt", "yuv420p", "-movflags", "+faststart", mp4]);
      if (fs.statSync(mp4).size <= VIDEO_LIMIT) return video;
    }
  }
  throw new Error(`${name}: comparison MP4 exceeds its evidence budget`);
}

function strongestFrame(clip) {
  const stats = ffmpeg([...clip.inputs.flat(), "-filter_complex", "ssim=shortest=1:stats_file=-", "-f", "null", "-"]);
  const scores = [...stats.matchAll(/n:(\d+).*?\bAll:([\d.]+)/g)];
  if (!scores.length) throw new Error(`${clip.name}: FFmpeg did not report frame comparisons`);
  const lowest = scores.reduce((a, b) => Number(a[2]) <= Number(b[2]) ? a : b);
  return Number(lowest[2]) < 1 ? Number(lowest[1]) - 1 : null;
}

function evidenceFiles(items) {
  return items.flatMap(item => [...(item.crops ?? []).map(crop => crop.file), item.image, item.video].filter(Boolean));
}

function evidenceMarkdown(items, prefix = "") {
  const lines = [];
  for (const item of items.filter(item => item.crops?.length || item.video)) {
    lines.push(`### ${item.name}`);
    for (const { file, frame, position: [x, y] } of item.crops ?? []) {
      const caption = `${item.name}${frame ? ` frame ${frame}` : ""} · ${x}% from left, ${y}% from top`;
      lines.push(caption, `![${caption}](${prefix}${file})`);
    }
    if (item.image) lines.push(`![${item.name} overview](${prefix}${item.image})`);
    if (item.video) lines.push(`[Cropped side-by-side MP4](${prefix}${item.video})`);
  }
  const pixels = items.filter(item => item.pixelOnly);
  if (pixels.length) lines.push("### Pixel-only differences", pixels.map(item => `- ${item.name}`).join("\n"));
  return lines;
}

async function fitEvidence(page, out, items) {
  const files = evidenceFiles(items);
  const size = () => files.reduce((total, file) => total + fs.statSync(path.join(out, file)).size, 0);
  if (size() <= PUBLISH_LIMIT) return;
  const originals = files.filter(file => file.endsWith(".jpg")).map(file => ({
    dest: path.join(out, file), isCrop: /-crop-\d+\.jpg$/.test(file), src: dataURL(path.join(out, file)),
  }));
  for (const quality of [0.76, 0.62, 0.48, 0.34, 0.24]) {
    for (const { dest, isCrop, src } of originals) {
      const jpeg = await page.evaluate(async ({ src, isCrop, quality }) => {
        const image = new Image();
        image.src = src;
        await image.decode();
        const canvas = document.createElement("canvas");
        const scale = isCrop ? 1 : Math.min(1, 1200 / image.width);
        canvas.width = Math.round(image.width * scale);
        canvas.height = Math.round(image.height * scale);
        canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL("image/jpeg", isCrop ? quality : 0.55).split(",")[1];
      }, { src, isCrop, quality });
      const bytes = Buffer.from(jpeg, "base64");
      if (bytes.length < fs.statSync(dest).size) fs.writeFileSync(dest, bytes);
    }
    if (size() <= PUBLISH_LIMIT) return;
  }
  throw new Error("Changed evidence exceeds 5 MiB");
}

function originSlug() {
  const remote = run("git", ["remote", "get-url", "--push", "origin"]);
  const match = remote.match(/^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/);
  if (!match) throw new Error("Publishing requires a GitHub origin");
  return match[1];
}

function pushEvidence(git, dir, pr) {
  const ref = "refs/heads/look-evidence";
  const tip = () => git("ls-remote", "origin", ref).split(/\s+/)[0];
  let parent = tip();
  for (let attempt = 1; ; attempt++) {
    if (parent) {
      git("fetch", "--no-tags", "--no-write-fetch-head", "--refmap=", "origin", ref);
      git("read-tree", parent);
    } else {
      git("read-tree", "--empty");
    }
    git("add", "-f", "--", dir);
    const tree = git("write-tree");
    const sha = git("commit-tree", tree, ...(parent ? ["-p", parent] : []), "-m", `Look evidence for PR #${pr}`);
    try {
      git("push", "origin", `${sha}:${ref}`);
      return sha;
    } catch (error) {
      if (attempt === 4) throw error;
      const latest = tip();
      if (latest === parent) throw error;
      parent = latest;
    }
  }
}

function publish(out, pr, items) {
  const files = evidenceFiles(items);
  if (!files.length && !items.some(item => item.pixelOnly)) {
    console.log("No visual changes to publish.");
    return;
  }
  const repo = originSlug();
  // Checkout-scoped gh credentials can live on the main checkout of a linked worktree.
  const common = run("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const ghDir = path.basename(common) === ".git" ? path.dirname(common) : REPO;
  const size = files.reduce((bytes, file) => bytes + fs.statSync(path.join(out, file)).size, 0);
  if (size > PUBLISH_LIMIT) throw new Error("Changed evidence exceeds 5 MiB");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "look-evidence-"));
  const dir = `pr${pr}/${randomBytes(8).toString("hex")}`;
  try {
    const work = path.join(temp, "work");
    fs.mkdirSync(work);
    const git = (...args) => run("git", ["--work-tree", work, ...args], {
      env: { ...process.env, GIT_INDEX_FILE: path.join(temp, "index") },
    });
    for (const file of files) {
      const dest = path.join(work, dir, file);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(path.join(out, file), dest);
    }
    const sha = files.length ? pushEvidence(git, dir, pr) : null;
    const raw = `https://raw.githubusercontent.com/${repo}/${sha}/${dir}/`;
    const body = ["## Look comparison", ...evidenceMarkdown(items, raw)];
    const comment = path.join(temp, "comment.md");
    fs.writeFileSync(comment, body.join("\n\n") + "\n");
    if (sha) console.log(`Evidence commit: ${sha} · ${size} bytes`);
    console.log(run("gh", ["pr", "comment", pr, "--repo", repo, "--body-file", comment], { cwd: ghDir }));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

async function main() {
  const args = process.argv.slice(2);
  const [before, after, flag, pr] = args;
  if (!NAME.test(before ?? "") || !NAME.test(after ?? "") ||
      !(args.length === 2 || args.length === 4 && flag === "--publish" && /^[1-9]\d*$/.test(pr))) {
    throw new Error("Usage: npm run look:compare -- <beforeRound> <afterRound> [--publish <PR number>]");
  }
  const dirs = [before, after].map(round => path.join(ROOT, round));
  const [base, next] = dirs.map(dir => JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")));
  const { images, clips } = packetPairs(dirs, base, next);
  const ffmpeg = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0;
  const comparison = `${before}-vs-${after}`;
  const root = path.join(ROOT, "compare");
  const out = path.join(root, comparison);
  fs.mkdirSync(root, { recursive: true });
  const stage = fs.mkdtempSync(path.join(root, ".compare-"));
  try {
    const items = [];
    const temp = fs.mkdtempSync(path.join(stage, ".frames-"));
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      for (const clip of clips) {
        if (clip.comparable && clip.inputs[0] && (ffmpeg || clip.inputs.every(input => input.length > 2))) {
          clip.frames = extractFrames(clip, temp);
        }
      }
      for (const { file, sources, clip, sheet } of images) {
        const name = file.slice(0, file.lastIndexOf("."));
        const gridMatch = sheet?.match(/^b(\d+)-(screen|zoom-.*)\.jpg$/);
        const screen = gridMatch?.[2] === "screen";
        const motion = clips.find(entry => entry.name === clip);
        const grid = gridMatch && sheetGrid(motion, Number(gridMatch[1]) - 1);
        if (gridMatch && !grid?.frames.length) {
          items.push({ name, skipped: "review frames could not be aligned" });
          continue;
        }
        const frames = screen && motion.frames ? grid.frames.map(({ number, slots }) => ({
          number: Number(number.slice(1)), slots, sources: frameFiles(motion.frames, Number(number.slice(1))),
        })).filter(frame => frame.sources.every(file => fs.existsSync(file))) : undefined;
        const result = await imagePair(page, sources, stage, `${name}.jpg`, { frames, grid });
        items.push({ name, ...result });
        if (frames?.length) {
          for (const crop of result.crops) {
            const score = crop.region.count / Math.sqrt(crop.area.w * crop.area.h);
            if (!motion.best || score > motion.best.score) motion.best = { item: items.at(-1), score, area: crop.area };
          }
        }
      }

      for (const clip of clips) {
        const { name, comparable, inputs } = clip;
        const skipped = !comparable ? "motion viewports differ (sheets and video)" :
          !ffmpeg ? "FFmpeg unavailable" : !inputs[0] ? "clip source missing" : null;
        if (skipped) {
          items.push({ name: `motion/${name}`, skipped });
          continue;
        }
        if (!clip.best) {
          const number = strongestFrame(clip);
          if (number !== null) {
            const name = `motion/${clip.name}/frame-${number}`;
            const result = await imagePair(page, frameFiles(clip.frames, number), stage, `${name}.jpg`);
            const item = { name, ...result };
            items.push(item);
            if (result.crops.length) clip.best = { item, area: result.crops[0].area };
          }
        }
        if (clip.best) clip.best.item.video = compareVideo(name, inputs, clip.best.area, stage);
        else items.push({ name: `motion/${name}` });
      }
      if (pr) await fitEvidence(page, stage, items);
    } finally {
      await browser.close();
      fs.rmSync(temp, { recursive: true, force: true });
    }

    const rest = items.filter(item => !item.crops?.length && !item.pixelOnly && !item.video)
      .map(({ name, skipped }) => `- ${name} · ${skipped ? `skipped (${skipped})` : "unchanged"}`);
    const lines = [`# Look comparison · ${comparison}`, ...evidenceMarkdown(items)];
    if (rest.length) lines.push("### Unchanged or skipped", rest.join("\n"));
    fs.writeFileSync(path.join(stage, "index.md"), lines.join("\n\n") + "\n");
    fs.rmSync(out, { recursive: true, force: true });
    fs.renameSync(stage, out);
    console.log(`Comparison: ${path.relative(REPO, path.join(out, "index.md"))} · ${items.filter(item => item.crops?.length || item.video).length} changed`);
    if (pr) publish(out, pr, items);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

module.exports = { fitEvidence, packetPairs, pushEvidence };
if (require.main === module) main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
