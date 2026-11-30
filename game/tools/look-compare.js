// Build review evidence from two recorded look rounds without running the game.
const fs = require("node:fs");
const { randomBytes } = require("node:crypto");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
const { chromium } = require("playwright");

const REPO = path.resolve(__dirname, "../..");
const ROOT = path.join(REPO, ".deckmaster/look");
const NAME = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;
const SAFE_PATH = /^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9]+)?$/;
const PUBLISH_LIMIT = 5 * 1024 * 1024;
const VIDEO_LIMIT = 650_000;
const GIF_LIMIT = 290_000;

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

async function imagePair(page, before, after, dest, byteLimit = Infinity) {
  const images = [before, after].map(file => {
    const type = file.endsWith(".png") ? "png" : "jpeg";
    return `data:image/${type};base64,${fs.readFileSync(file).toString("base64")}`;
  });
  const { jpeg, changed } = await page.evaluate(async ({ images, byteLimit }) => {
    const [left, right] = await Promise.all(images.map(async src => {
      const image = new Image();
      image.src = src;
      await image.decode();
      return image;
    }));
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    let changed = left.width !== right.width || left.height !== right.height;
    if (!changed) {
      canvas.width = left.width;
      canvas.height = left.height;
      const pixels = image => {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(image, 0, 0);
        return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      };
      const a = pixels(left), b = pixels(right);
      // Judge each channel at native resolution so a small label edit can register.
      for (let i = 0; i < a.length; i++) {
        if (Math.abs(a[i] - b[i]) > 12) {
          changed = true;
          break;
        }
      }
    }

    const bar = 36;
    for (const width of [1000, 850, 725, 600, 500, 400, 320, 240]) {
      const heights = [left, right].map(image => Math.round(image.height * width / image.width));
      canvas.width = 2 * width;
      canvas.height = bar + Math.max(...heights);
      ctx.fillStyle = "#18191b";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = "#fff";
      ctx.font = "bold 18px sans-serif";
      ctx.fillText("BEFORE", 14, 25);
      ctx.fillText("AFTER", width + 14, 25);
      ctx.drawImage(left, 0, bar, width, heights[0]);
      ctx.drawImage(right, width, bar, width, heights[1]);
      const jpeg = canvas.toDataURL("image/jpeg", 0.72).split(",")[1];
      if (!changed || jpeg.length * 0.75 <= byteLimit) return { jpeg, changed };
    }
    return { changed };
  }, { images, byteLimit });
  if (!jpeg) throw new Error(`${path.basename(dest)}: JPEG exceeds its evidence budget`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, Buffer.from(jpeg, "base64"));
  return changed;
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
      if (comparable) images.push({ file: `motion/${name}/review/${sheet}`, sources });
    }
    const inputs = [left, right].map((clip, i) => clipInput(dirs[i], clip, sides[i]));
    if (Boolean(inputs[0]) !== Boolean(inputs[1])) {
      throw new Error(`Clip source for ${name} is missing from ${inputs[0] ? "AFTER" : "BEFORE"}`);
    }
    return { name, comparable, inputs };
  });
  return { images, clips };
}

function compareVideo(name, before, after, out) {
  const video = `motion/${name}/clip.mp4`;
  const animation = `motion/${name}/clip.gif`;
  const mp4 = path.join(out, video), gif = path.join(out, animation);
  fs.mkdirSync(path.dirname(mp4), { recursive: true });
  const label = text => `pad=ceil(iw/2)*2:ceil(ih/2)*2+36:0:36:color=0x18191b,drawtext=text=${text}:x=14:y=9:fontsize=18:fontcolor=white,setsar=1`;
  const stack = `[left]${label("BEFORE")}[l];[right]${label("AFTER")}[r];[l][r]hstack,scale=1600:-2[stack]`;
  const graph = "[0:v]format=yuv420p,split[left][a];[1:v]format=yuv420p,split[right][b];" +
    "[a][b]ssim=shortest=1:stats_file=-[similarity];" + stack;
  const ffmpeg = args => run("ffmpeg", ["-nostdin", "-y", "-loglevel", "error", "-filter_complex_threads", "2", ...args]);
  let stats;
  for (const crf of [30, 34, 38, 42, 46, 50]) {
    stats = ffmpeg(["-progress", "pipe:1", ...before, ...after, "-filter_complex", graph,
      "-map", "[stack]", "-c:v", "libx264", "-crf", String(crf), "-pix_fmt", "yuv420p", "-movflags", "+faststart", mp4,
      "-map", "[similarity]", "-f", "null", "-"]);
    if (fs.statSync(mp4).size <= VIDEO_LIMIT) break;
  }
  if (fs.statSync(mp4).size > VIDEO_LIMIT) throw new Error(`${name}: comparison MP4 exceeds its evidence budget`);

  // Compare the aligned frames. The stack holds the last frame of the shorter input.
  const scores = [...stats.matchAll(/\bAll:([\d.]+)/g)];
  const frames = [...stats.matchAll(/^frame=\s*(\d+)$/gm)].at(-1);
  if (!scores.length || !frames) throw new Error(`${name}: FFmpeg did not report frame comparisons`);
  const changed = Number(frames[1]) !== scores.length || scores.some(([, score]) => Number(score) < 0.9999);
  if (!changed) return { name: `motion/${name}`, changed, video };

  for (const width of [440, 360, 280, 220, 160]) {
    // Play the full sequence at twice speed so the last beat is visible too.
    ffmpeg(["-i", mp4, "-filter_complex",
      `setpts=PTS/2,fps=5,scale=${width}:-2:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse`, "-loop", "0", gif]);
    if (fs.statSync(gif).size <= GIF_LIMIT) return { name: `motion/${name}`, changed, video, animation };
  }
  throw new Error(`${name}: comparison animation exceeds its evidence budget`);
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
  const changed = items.filter(item => item.changed);
  if (!changed.length) {
    console.log("No visual changes to publish.");
    return;
  }
  const repo = originSlug();
  // Checkout-scoped gh credentials can live on the main checkout of a linked worktree.
  const common = run("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const ghDir = path.basename(common) === ".git" ? path.dirname(common) : REPO;
  const files = changed.flatMap(item => [item.image, item.animation, item.video].filter(Boolean));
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
    const sha = pushEvidence(git, dir, pr);

    const raw = `https://raw.githubusercontent.com/${repo}/${sha}/${dir}`;
    const body = ["## Look comparison"];
    for (const { name, image, video, animation } of changed) {
      body.push(`### ${name}`, `![${name} before and after](${raw}/${image || animation})`);
      if (video) body.push(`[Side-by-side MP4](${raw}/${video})`);
    }
    const comment = path.join(temp, "comment.md");
    fs.writeFileSync(comment, body.join("\n\n") + "\n");
    console.log(`Evidence commit: ${sha} · ${size} bytes`);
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
  const videoCount = ffmpeg ? clips.filter(clip => clip.comparable && clip.inputs[0]).length : 0;
  const jpegLimit = pr ? Math.floor((PUBLISH_LIMIT - videoCount * (VIDEO_LIMIT + GIF_LIMIT)) / Math.max(images.length, 1)) : Infinity;
  if (jpegLimit <= 0) throw new Error("Clips exceed the available evidence budget");
  const comparison = `${before}-vs-${after}`;
  const root = path.join(ROOT, "compare");
  const out = path.join(root, comparison);
  fs.mkdirSync(root, { recursive: true });
  const stage = fs.mkdtempSync(path.join(root, ".compare-"));
  try {
    const items = [];
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      for (const { file, sources } of images) {
        const image = file.replace(/\.(?:png|jpg)$/, ".jpg");
        const changed = await imagePair(page, ...sources, path.join(stage, image), jpegLimit);
        items.push({ name: file.slice(0, file.lastIndexOf(".")), image, changed });
      }
    } finally {
      await browser.close();
    }

    for (const { name, comparable, inputs } of clips) {
      const skipped = !comparable ? "motion viewports differ (sheets and video)" :
        !ffmpeg ? "FFmpeg unavailable" : !inputs[0] ? "clip source missing" : null;
      if (skipped) items.push({ name: `motion/${name}`, skipped });
      else items.push(compareVideo(name, ...inputs, stage));
    }

    items.sort((a, b) => Number(Boolean(b.changed)) - Number(Boolean(a.changed)));
    const lines = items.map(({ name, image, video, animation, changed, skipped }) => {
      if (skipped) return `- ${name} · skipped (${skipped})`;
      const links = [image && `[JPEG](${image})`, video && `[MP4](${video})`, animation && `[GIF](${animation})`].filter(Boolean);
      return `- ${name} · ${changed ? "changed" : "unchanged"} · ${links.join(" · ")}`;
    });
    fs.writeFileSync(path.join(stage, "index.md"), [`# Look comparison · ${comparison}`, "", ...lines, ""].join("\n"));
    fs.rmSync(out, { recursive: true, force: true });
    fs.renameSync(stage, out);
    console.log(`Comparison: ${path.relative(REPO, path.join(out, "index.md"))} · ${items.filter(item => item.changed).length} changed`);
    if (pr) publish(out, pr, items);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

module.exports = { imagePair, packetPairs, pushEvidence };
if (require.main === module) main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
