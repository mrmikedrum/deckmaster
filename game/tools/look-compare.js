// Build review evidence from two recorded look rounds without running the game.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
const { chromium } = require("playwright");

const REPO = path.resolve(__dirname, "../..");
const ROOT = path.join(REPO, ".deckmaster/look");
const HALF = 1210;
const NAME = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;
const SAFE_PATH = /^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9]+)?$/;
const VIDEO_LIMIT = 5_000_000;
const GIF_LIMIT = 4_000_000;

function run(command, args, options) {
  return execFileSync(command, args, { cwd: REPO, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], ...options }).trim();
}

function matched(before, after) {
  const available = new Set(after);
  return before.filter(name => available.has(name));
}

function packetPath(dir, file) {
  if (typeof file !== "string" || !SAFE_PATH.test(file)) throw new Error("Invalid path in look packet");
  return path.join(dir, file);
}

async function imagePair(page, before, after, dest) {
  const images = [before, after].map(file => {
    const type = file.endsWith(".png") ? "png" : "jpeg";
    return `data:image/${type};base64,${fs.readFileSync(file).toString("base64")}`;
  });
  const { jpeg, changed } = await page.evaluate(async ({ images, width }) => {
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
      // Ignore small channel shifts and isolated pixels, at the original resolution.
      const limit = left.width * left.height * 0.0005;
      let different = 0;
      for (let i = 0; i < a.length; i += 4) {
        if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]),
          Math.abs(a[i + 2] - b[i + 2]), Math.abs(a[i + 3] - b[i + 3])) > 12 && ++different > limit) {
          changed = true;
          break;
        }
      }
    }

    const heights = [left, right].map(image => Math.round(image.height * width / image.width));
    const bar = 36;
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
    return { jpeg: canvas.toDataURL("image/jpeg", 0.8).split(",")[1], changed };
  }, { images, width: HALF });
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, Buffer.from(jpeg, "base64"));
  return changed;
}

function reviewSheets(dir, clip) {
  const review = path.dirname(clip.review);
  return fs.readdirSync(packetPath(dir, review))
    .filter(file => /^[a-zA-Z0-9_-]+\.jpg$/.test(file))
    .sort();
}

function clipInput(dir, clip) {
  if (clip.video) return ["-i", packetPath(dir, clip.video)];
  if (clip.frames) return ["-framerate", String(clip.fps), "-i", path.join(packetPath(dir, clip.frames), "%03d.jpg")];
  return null;
}

function compareVideo(name, before, after, out) {
  const video = `motion/${name}/clip.mp4`;
  const animation = `motion/${name}/clip.gif`;
  const mp4 = path.join(out, video), gif = path.join(out, animation);
  fs.mkdirSync(path.dirname(mp4), { recursive: true });
  const label = text => `pad=ceil(iw/2)*2:ceil(ih/2)*2+36:0:36:color=0x18191b,drawtext=text=${text}:x=14:y=9:fontsize=18:fontcolor=white,setsar=1`;
  const stack = `[left]${label("BEFORE")}[l];[right]${label("AFTER")}[r];[l][r]hstack[stack]`;
  const graph = "[0:v]format=yuv420p,split[left][a];[1:v]format=yuv420p,split[right][b];" +
    "[a][b]ssim=shortest=1:stats_file=-[similarity];" + stack;
  const ffmpeg = args => run("ffmpeg", ["-nostdin", "-y", "-loglevel", "error", "-filter_complex_threads", "2", ...args]);
  let stats;
  for (const crf of [20, 26, 32, 38]) {
    stats = ffmpeg(["-progress", "pipe:1", ...before, ...after, "-filter_complex", graph,
      "-map", "[stack]", "-c:v", "libx264", "-crf", String(crf), "-pix_fmt", "yuv420p", "-movflags", "+faststart", mp4,
      "-map", "[similarity]", "-f", "null", "-"]);
    if (fs.statSync(mp4).size <= VIDEO_LIMIT) break;
  }
  if (fs.statSync(mp4).size > VIDEO_LIMIT) throw new Error(`${name}: comparison MP4 exceeds 5 MB`);

  // Compare the aligned frames. The stack holds the last frame of the shorter input.
  const scores = [...stats.matchAll(/\bAll:([\d.]+)/g)];
  const frames = [...stats.matchAll(/^frame=\s*(\d+)$/gm)].at(-1);
  if (!scores.length || !frames) throw new Error(`${name}: FFmpeg did not report frame comparisons`);
  const changed = Number(frames[1]) !== scores.length || scores.some(([, score]) => Number(score) < 0.9999);
  if (!changed) return { name: `motion/${name}`, changed, video };

  for (const width of [900, 720, 540, 360]) {
    // Play the full sequence at twice speed so the last beat is visible too.
    ffmpeg(["-i", mp4, "-filter_complex",
      `setpts=PTS/2,fps=8,scale=${width}:-2:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse`, "-loop", "0", gif]);
    if (fs.statSync(gif).size <= GIF_LIMIT) return { name: `motion/${name}`, changed, video, animation };
  }
  throw new Error(`${name}: comparison animation exceeds 4 MB`);
}

function originSlug() {
  const remote = run("git", ["remote", "get-url", "--push", "origin"]);
  const match = remote.match(/^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/);
  if (!match) throw new Error("Publishing requires a GitHub origin");
  return match[1];
}

function publish(out, comparison, pr, items) {
  const changed = items.filter(item => item.changed);
  if (!changed.length) {
    console.log("No visual changes to publish.");
    return;
  }
  const repo = originSlug();
  // Checkout-scoped gh credentials can live on the main checkout of a linked worktree.
  const common = run("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const ghDir = path.basename(common) === ".git" ? path.dirname(common) : REPO;
  const ref = "refs/heads/look-evidence";
  const parent = run("git", ["ls-remote", "origin", ref]).split(/\s+/)[0];
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "look-evidence-"));
  const dir = `${pr}/${comparison}`;
  try {
    const work = path.join(temp, "work");
    fs.mkdirSync(work);
    const git = (...args) => run("git", ["--work-tree", work, ...args], {
      env: { ...process.env, GIT_INDEX_FILE: path.join(temp, "index") },
    });
    if (parent) {
      git("fetch", "--no-tags", "--no-write-fetch-head", "--refmap=", "origin", ref);
      git("read-tree", parent);
    }
    git("rm", "-rf", "--cached", "--ignore-unmatch", "--", dir);
    for (const item of changed) {
      for (const file of [item.image, item.animation, item.video].filter(Boolean)) {
        const dest = path.join(work, dir, file);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(path.join(out, file), dest);
      }
    }
    git("add", "-f", "--", dir);
    const tree = git("write-tree");
    const sha = git("commit-tree", tree, ...(parent ? ["-p", parent] : []), "-m", `Look evidence for PR #${pr}: ${comparison}`);
    git("push", "origin", `${sha}:${ref}`);

    const raw = `https://raw.githubusercontent.com/${repo}/${sha}/${dir}`;
    const body = [`## Look comparison · ${comparison}`];
    for (const { name, image, video, animation } of changed) {
      body.push(`### ${name}`, `![${name} before and after](${raw}/${image || animation})`);
      if (video) body.push(`[Side-by-side MP4](${raw}/${video})`);
    }
    const comment = path.join(temp, "comment.md");
    fs.writeFileSync(comment, body.join("\n\n") + "\n");
    console.log(`Evidence commit: ${sha}`);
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
  const comparison = `${before}-vs-${after}`;
  const root = path.join(ROOT, "compare");
  const out = path.join(root, comparison);
  fs.mkdirSync(root, { recursive: true });
  const stage = fs.mkdtempSync(path.join(root, ".compare-"));
  try {
    const items = [];
    const clips = matched(base.clips.map(c => c.name), next.clips.map(c => c.name))
      .map(name => [base.clips.find(c => c.name === name), next.clips.find(c => c.name === name)]);
    if (clips.some(([clip]) => !NAME.test(clip.name))) throw new Error("Invalid clip name in look packet");
    const comparable = ([left, right]) => JSON.stringify(left.viewport) === JSON.stringify(right.viewport);
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      async function pair(file, sources) {
        const image = file.replace(/\.(?:png|jpg)$/, ".jpg");
        const changed = await imagePair(page, ...sources, path.join(stage, image));
        items.push({ name: file.slice(0, file.lastIndexOf(".")), image, changed });
      }
      for (const file of matched(base.stills, next.stills)) {
        if (!file.endsWith(".png")) throw new Error("Expected a PNG still in look packet");
        await pair(file, dirs.map(dir => packetPath(dir, file)));
      }
      for (const [left, right] of clips.filter(comparable)) {
        const sheets = matched(reviewSheets(dirs[0], left), reviewSheets(dirs[1], right));
        for (const file of sheets) {
          const sources = [left, right].map((clip, i) => packetPath(dirs[i], path.join(path.dirname(clip.review), file)));
          await pair(`motion/${left.name}/review/${file}`, sources);
        }
      }
    } finally {
      await browser.close();
    }

    const ffmpeg = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0;
    for (const clipsPair of clips) {
      const [left, right] = clipsPair;
      const name = `motion/${left.name}`;
      const inputs = [clipInput(dirs[0], left), clipInput(dirs[1], right)];
      const skipped = !comparable(clipsPair) ? "motion viewports differ (sheets and video)" :
        !ffmpeg ? "FFmpeg unavailable" : inputs.includes(null) ? "clip source missing" : null;
      if (skipped) items.push({ name, skipped });
      else items.push(compareVideo(left.name, ...inputs, stage));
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
    if (pr) publish(out, comparison, pr, items);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
