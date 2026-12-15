#!/usr/bin/env node
// Local web UI for the guitar-tab-video skill.
//
//   node ~/.claude/skills/guitar-tab-video/ui/server.mjs [--port 4747] [--out ./tab-videos]
//
// Upload audio + tab (+ logo, stem), press Cook: parse -> sync -> build -> check -> snapshots.
// Then fix timing (shift / re-sync), open the HyperFrames preview, and render the MP4.
// Every video is a folder under --out (default: ./tab-videos in the folder you launch from).
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SK = path.resolve(HERE, "../scripts");
import { loadConfig, SKILL_DIR } from "../scripts/lib/config.mjs";
const CONFIG = loadConfig();
const HF = CONFIG.hyperframesCli;
const PY = CONFIG.python;

const argv = process.argv.slice(2);
const opt = (n, d) => (argv.includes("--" + n) ? argv[argv.indexOf("--" + n) + 1] : d);
const PORT = Number(opt("port", process.env.PORT || 4747));
const OUT = path.resolve(opt("out", "tab-videos"));
fs.mkdirSync(OUT, { recursive: true });

const SCORE_EXT = /\.(gp|gp3|gp4|gp5|gpx|xml|musicxml|mxl|tex|atex|alphatex)$/i;
const TUNINGS = {
  standard: ["E4", "B3", "G3", "D3", "A2", "E2"],
  dropd: ["E4", "B3", "G3", "D3", "A2", "D2"],
  halfdown: ["D#4", "A#3", "F#3", "C#3", "G#2", "D#2"],
  dropcs: ["D#4", "A#3", "F#3", "C#3", "G#2", "C#2"],
  wholedown: ["D4", "A3", "F3", "C3", "G2", "D2"],
  dropc: ["D4", "A3", "F3", "C3", "G2", "C2"],
  csstandard: ["C#4", "G#3", "E3", "B2", "F#2", "C#2"],
  dropb: ["C#4", "G#3", "E3", "B2", "F#2", "B1"],
  cstandard: ["C4", "G3", "D#3", "A#2", "F2", "C2"],
};
const stringNamesOf = (t) => t.map((n, i) => (i === 0 ? n.replace(/\d+$/, "").toLowerCase() : n.replace(/\d+$/, "")));

// where the transcription tools (demucs + basic-pitch) live: config.json, see setup.sh
const TPY = CONFIG.transcribePython;
const CACHE = CONFIG.cacheDir;
const transcribeEnv = () =>
  CACHE ? { TORCH_HOME: path.join(CACHE, "torch"), HF_HOME: path.join(CACHE, "huggingface"), XDG_CACHE_HOME: CACHE, TMPDIR: path.join(CACHE, "tmp") } : {};

// ---------------------------------------------------------------- link downloads (yt-dlp)
// Audio from a link (YouTube etc.), optionally only a from-to clip. Kept under <out>/_downloads/<id>/
// until a video uses it (then copied into that video's input/ folder).
const YTDLP = CONFIG.ytdlp;
const fetches = new Map();
const DL = path.join(OUT, "_downloads");

function startFetch({ url, from, to }) {
  const id = "dl" + Date.now().toString(36);
  const dir = path.join(DL, id);
  fs.mkdirSync(dir, { recursive: true });
  const st = { id, url, from, to, status: "running", progress: 0, log: "", file: null, title: null, uploader: null, duration: null };
  fetches.set(id, st);
  const args = ["--no-playlist", "--newline", "--no-part", "-f", "bestaudio/best", "-x", "--audio-format", "mp3", "--audio-quality", "0",
    "--write-info-json", "-o", path.join(dir, "audio.%(ext)s")];
  if (from != null || to != null) {
    args.push("--download-sections", `*${from ?? 0}-${to ?? "inf"}`, "--force-keyframes-at-cuts");
  }
  args.push("--", url);
  const p = spawn(YTDLP, args, { cwd: dir, env: { ...process.env, PATH: `${process.env.PATH}:/opt/homebrew/bin:/usr/local/bin` } });
  st.proc = p;
  const onData = (d) => {
    const t = String(d);
    st.log = (st.log + t).slice(-4000);
    const m = [...t.matchAll(/\[download\]\s+([\d.]+)%/g)].pop();
    if (m) st.progress = Math.min(99, Number(m[1]));
    const tm = [...t.matchAll(/time=(\d+):(\d+):([\d.]+)/g)].pop(); // ffmpeg progress when cutting a section
    if (tm && to != null) {
      const sec = Number(tm[1]) * 3600 + Number(tm[2]) * 60 + Number(tm[3]);
      st.progress = Math.min(99, (100 * sec) / Math.max(1, to - (from ?? 0)));
    }
  };
  p.stdout.on("data", onData);
  p.stderr.on("data", onData);
  p.on("error", (e) => {
    st.status = "error";
    st.error = e.code === "ENOENT" ? "yt-dlp is not installed (brew install yt-dlp)." : e.message;
  });
  p.on("close", (code) => {
    st.proc = null;
    if (st.status === "error") return;
    const mp3 = fs.readdirSync(dir).find((f) => /^audio\.(mp3|m4a|opus|webm|wav)$/.test(f));
    if (code !== 0 || !mp3) {
      st.status = "error";
      const lines = st.log.split("\n").filter((l) => /ERROR|error/.test(l));
      st.error = (lines.pop() || `yt-dlp failed (exit ${code})`).replace(/^.*ERROR:\s*/, "").slice(0, 300);
      return;
    }
    st.file = path.join(dir, mp3);
    try {
      const info = JSON.parse(fs.readFileSync(path.join(dir, fs.readdirSync(dir).find((f) => f.endsWith(".info.json"))), "utf8"));
      st.title = info.track || info.title || null;
      st.artist = info.artist || info.creator || null;
      st.uploader = info.uploader || info.channel || null;
      st.fullDuration = info.duration || null;
    } catch {}
    const probe = spawn("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", st.file]);
    let o = "";
    probe.stdout.on("data", (d) => (o += d));
    probe.on("close", () => {
      st.duration = Number(o.trim()) || null;
      st.progress = 100;
      st.status = "done";
    });
  });
  return st;
}
const pubFetch = (f) => {
  const { proc, file, ...rest } = f;
  return { ...rest, hasFile: !!file };
};

// ---------------------------------------------------------------- jobs
const jobs = new Map(); // id -> job (in memory; persisted to <dir>/job.json)

function save(job) {
  const { proc, ...rest } = job;
  fs.writeFileSync(path.join(job.dir, "job.json"), JSON.stringify(rest, null, 1));
}
function loadJobs() {
  for (const id of fs.readdirSync(OUT)) {
    const f = path.join(OUT, id, "job.json");
    if (!fs.existsSync(f)) continue;
    try {
      const j = JSON.parse(fs.readFileSync(f, "utf8"));
      if (j.status === "running") j.status = "stopped";
      jobs.set(id, j);
    } catch {}
  }
}
loadJobs();

function slugify(s) {
  return (s || "video").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "video";
}
function logTo(job, text) {
  fs.appendFileSync(path.join(job.dir, "log.txt"), text);
  job.log = (job.log + text).slice(-12000);
}

// the first JSON object printed (some steps print a second one, e.g. sync's report line)
function firstJson(out) {
  const i = out.indexOf("{");
  if (i < 0) return null;
  try {
    return JSON.parse(out.slice(i, out.lastIndexOf("}") + 1));
  } catch {}
  let depth = 0, str = false, esc = false;
  for (let k = i; k < out.length; k++) {
    const c = out[k];
    if (str) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') str = false;
    } else if (c === '"') str = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) {
      try {
        return JSON.parse(out.slice(i, k + 1));
      } catch {
        return null;
      }
    }
  }
  return null;
}

function run(job, label, cmd, args, { cwd = job.dir, json = false, env = {} } = {}) {
  return new Promise((resolve, reject) => {
    logTo(job, `\n$ ${label}\n`);
    const p = spawn(cmd, args, { cwd, env: { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1", ...env } });
    job.proc = p;
    let out = "";
    p.stdout.on("data", (d) => {
      out += d;
      logTo(job, String(d));
    });
    p.stderr.on("data", (d) => logTo(job, String(d)));
    p.on("error", (e) => reject(new Error(`${label}: ${e.message}`)));
    p.on("close", (code) => {
      job.proc = null;
      if (code !== 0 && !json) return reject(new Error(`${label} failed (exit ${code})`));
      if (!json) return resolve(out);
      const parsed = firstJson(out);
      if (parsed) resolve(parsed);
      else code === 0 ? resolve({}) : reject(new Error(`${label} failed (exit ${code})`));
    });
  });
}

async function pipeline(job, steps) {
  if (job.status === "running") throw new Error("this video is busy");
  job.status = "running";
  job.error = null;
  job.steps = steps.map((name) => ({ name, status: "pending" }));
  save(job);
  for (const s of job.steps) {
    s.status = "running";
    job.step = s.name;
    const t0 = Date.now();
    save(job);
    try {
      await STEPS[s.name](job);
      s.status = "done";
      s.ms = Date.now() - t0;
    } catch (e) {
      s.status = "error";
      job.status = "error";
      job.error = String(e.message || e);
      logTo(job, `\n!! ${job.error}\n`);
      save(job);
      return;
    }
    save(job);
  }
  job.status = "done";
  job.step = null;
  save(job);
}

function applyCountIn(s, o) {
  if (o.countText === "") s.countIn = false;
  else if (o.countText) s.countIn = { text: o.countText, max: 4 };
}
const songPath = (job) => path.join(job.dir, "song.json");
const readSong = (job) => JSON.parse(fs.readFileSync(songPath(job), "utf8"));
const writeSong = (job, s) => fs.writeFileSync(songPath(job), JSON.stringify(s, null, 1));

// the second image (artist / brand silhouette), the text on the guitar and the comet go into song.json
async function decorate(job, s) {
  const o = job.opts;
  if (job.inputs.silhouette && !job.inputs.silhouettePng) {
    const r = await run(job, "silhouette (cut-out)", PY, [path.join(SK, "silhouette.py"), job.inputs.silhouette, "--out", "input/silhouette.png"], { json: true });
    if (!r.ok) throw new Error(r.error || "could not prepare the silhouette image");
    job.inputs.silhouettePng = "input/silhouette.png";
  }
  if (job.inputs.silhouettePng) s.silhouette = job.inputs.silhouettePng;
  s.style = { ...(s.style || {}) };
  if (o.guitarText != null) s.style.guitarText = o.guitarText;
  if (o.comet === false) s.style.comet = false;
}

function syncArgs(job) {
  const o = job.opts;
  const a = ["align", "song.json", "--report", "sync.png"];
  if (o.from != null) a.push("--from", String(o.from));
  if (o.to != null) a.push("--to", String(o.to));
  if (job.inputs.stem) a.push("--stem", job.inputs.stem);
  if (o.quantize) a.push("--quantize");
  for (const p of o.pins || []) a.push("--pin", p);
  return a;
}

const STEPS = {
  async parse(job) {
    const o = job.opts;
    const a = [path.join(SK, "tab2json.mjs"), job.inputs.tab, "--out", "song.json", "--audio", job.inputs.audio];
    if (o.title) a.push("--title", o.title);
    if (o.artist) a.push("--artist", o.artist);
    if (o.section) a.push("--section", o.section);
    if (job.inputs.logo) a.push("--logo", job.inputs.logo);
    if (o.track != null && o.track !== "") a.push("--track", String(o.track));
    if (o.fromBar) a.push("--from-bar", String(o.fromBar));
    if (o.toBar) a.push("--to-bar", String(o.toBar));
    const r = await run(job, "tab2json", "node", a, { json: true });
    if (!r.ok) throw new Error("could not read the tab");
    job.parse = { kind: r.kind, notes: r.notes, bars: r.bars, techniques: r.techniques, warnings: r.warnings || [] };
    if (!r.notes) throw new Error("no notes found in the tab");
    const s = readSong(job);
    if (o.tuning && o.tuning !== "auto" && TUNINGS[o.tuning]) {
      s.tuning = TUNINGS[o.tuning];
      s.stringNames = stringNamesOf(s.tuning);
    }
    applyCountIn(s, o);
    await decorate(job, s);
    writeSong(job, s);
  },
  async transcribe(job) {
    if (!TPY || !fs.existsSync(TPY)) throw new Error("The transcription tools are not installed (see config.json / SKILL.md: demucs + basic-pitch venv).");
    const o = job.opts;
    if (CACHE) fs.mkdirSync(path.join(CACHE, "tmp"), { recursive: true });
    const a = [path.join(SK, "audio2tab.py"), job.inputs.audio, "--out", "song.json", "--tab", "tab.txt"];
    if (o.title) a.push("--title", o.title);
    if (o.artist) a.push("--artist", o.artist);
    if (o.section) a.push("--section", o.section);
    if (job.inputs.logo) a.push("--logo", job.inputs.logo);
    if (job.inputs.stem) a.push("--stem", job.inputs.stem);
    if (o.from != null) a.push("--from", String(o.from));
    if (o.to != null) a.push("--to", String(o.to));
    if (o.tuning && o.tuning !== "auto") a.push("--tuning", o.tuning);
    a.push("--part", o.part === "all" ? "all" : "lead", "--separator", o.separator === "roformer" ? "roformer" : "demucs");
    const r = await run(job, `audio2tab (${o.separator === "roformer" ? "bs-roformer" : "demucs"} + basic-pitch, ${o.part === "all" ? "whole part" : "lead only"})`, TPY, a, { json: true, env: transcribeEnv() });
    if (!r.ok) throw new Error(r.error || "transcription failed");
    job.transcribe = r;
    job.parse = { kind: "audio", notes: r.notes, bars: null, techniques: r.techniques, warnings: [] };
    const s = readSong(job);
    applyCountIn(s, o);
    await decorate(job, s);
    writeSong(job, s);
    job.ver = (job.ver || 0) + 1;
  },
  // The person's custom instructions, applied on top of the skill by a headless Claude agent.
  // It may read the skill and HyperFrames docs, edit only this video's song.json / project files,
  // and run exactly one command: the rebuild. Nothing else (no other shell, no edits to the skill).
  async custom(job) {
    const ask = (job.opts.customPrompt || "").trim();
    if (!ask) return;
    const ROOT = path.resolve(SK, "..");
    const HFDIR = path.resolve(path.dirname(HF), "..");
    const rebuild = `node ${path.join(SK, "build.mjs")} song.json --out project`;
    const prompt = `You are customizing ONE guitar tab video, on top of the guitar-tab-video skill.

Read the skill first: ${ROOT}/SKILL.md, plus ${ROOT}/references/song-format.md (song.json) and ${ROOT}/references/style.md (the look).
Style keys and defaults: ${ROOT}/scripts/lib/geometry.mjs (DEFAULT_STYLE). How a scene is built: ${ROOT}/scripts/build.mjs.
HyperFrames rules, if you edit compositions: ${HFDIR}/SKILL.md.

This video's folder is the current directory:
- song.json: the timed notes, header text and a "style" object of overrides. Changes here survive every rebuild, so prefer them: per-note "label", techniques, the style keys.
- project/: the HyperFrames project built from song.json (index.html, compositions/*.html). Every rebuild overwrites it. Edit it only for things song.json can't express. Do it AFTER your last rebuild.
- input/: the person's uploads. Do not touch them.

To rebuild after editing song.json, run exactly: ${rebuild}

How this runs: you are one step of the pipeline. Right after you, the pipeline runs the HyperFrames check and takes snapshot frames, so don't try to run those (they're blocked). You run again after every rebuild (cook, re-run, timing shift), so edits you make in project/ are re-applied each time.

Rules:
- Edit only files in this folder. Never edit the skill.
- Don't render, install, download, or change the audio timing unless asked.
- Keep every composition valid for HyperFrames: one paused GSAP timeline per composition, registered in window.__timelines; deterministic (no Math.random, no timers).
- If something can't be done with these limits, say so plainly.

The person's request:
"""
${ask}
"""

End with 2-5 short lines on exactly what you changed (or what you couldn't do and why).`;
    const songBefore = fs.statSync(songPath(job)).mtimeMs;
    const args = ["-p", prompt, "--output-format", "json",
      "--allowedTools", "Read", "Glob", "Grep", "Edit", "Write", `Bash(${rebuild})`,
      "--add-dir", ROOT, "--add-dir", HFDIR,
      "--disallowedTools", `Edit(/${ROOT}/**)`, `Write(/${ROOT}/**)`, `Edit(/${HFDIR}/**)`, `Write(/${HFDIR}/**)`,
      `Edit(/${path.join(job.dir, "input")}/**)`, `Write(/${path.join(job.dir, "input")}/**)`];
    if (CONFIG.customModel) args.push("--model", CONFIG.customModel);
    const r = await run(job, "custom instructions (Claude agent)", CLAUDE || "claude", args, {
      json: true,
      env: { PATH: `${path.dirname(process.execPath)}:${process.env.PATH}:/opt/homebrew/bin:/usr/local/bin` },
    });
    if (r.is_error || r.result == null) throw new Error(`the custom-instructions agent failed: ${String(r.result || r.subtype || "no answer").slice(0, 300)}`);
    job.custom = { summary: String(r.result).trim().slice(-1500), denied: (r.permission_denials || []).map((d) => d.tool_name), secs: Math.round((r.duration_ms || 0) / 1000) };
    // edited song.json but forgot to rebuild: rebuild so the video matches
    const neck = path.join(job.dir, "project/compositions/neck.html");
    if (fs.statSync(songPath(job)).mtimeMs > songBefore && (!fs.existsSync(neck) || fs.statSync(songPath(job)).mtimeMs > fs.statSync(neck).mtimeMs)) {
      await run(job, "rebuild after custom edits", "node", [path.join(SK, "build.mjs"), "song.json", "--out", "project"], { json: true });
    }
    job.ver = (job.ver || 0) + 1;
  },
  async report(job) {
    await run(job, "sync report", PY, [path.join(SK, "sync.py"), "report", "song.json", "--png", "sync.png"]);
    job.sync = { mode: "audio", pitchMatch: null };
    job.ver = (job.ver || 0) + 1;
  },
  async sync(job) {
    const r = await run(job, "sync align", PY, [path.join(SK, "sync.py"), ...syncArgs(job)], { json: true });
    job.sync = r;
    job.ver = (job.ver || 0) + 1;
  },
  async shift(job) {
    await run(job, `shift ${job.opts.shiftBy}s`, PY, [path.join(SK, "sync.py"), "shift", "song.json", "--by", String(job.opts.shiftBy)]);
    job.shiftTotal = Math.round(((job.shiftTotal || 0) + Number(job.opts.shiftBy)) * 1000) / 1000;
    await run(job, "report", PY, [path.join(SK, "sync.py"), "report", "song.json", "--png", "sync.png"]);
    job.ver = (job.ver || 0) + 1;
  },
  async build(job) {
    const proj = path.join(job.dir, "project");
    if (!fs.existsSync(path.join(proj, "hyperframes.json")) && !fs.existsSync(path.join(proj, "compositions"))) {
      await run(job, "hyperframes init", "node", [HF, "init", "project", "--skip-skills"]);
    }
    const r = await run(job, "build", "node", [path.join(SK, "build.mjs"), "song.json", "--out", "project"], { json: true });
    if (!r.ok) throw new Error("build failed");
    job.build = r;
  },
  async check(job) {
    const r = await run(job, "hyperframes check", "node", [HF, "check", "--json"], { cwd: path.join(job.dir, "project"), json: true });
    const errors = [];
    const counts = {};
    (function walk(o) {
      if (Array.isArray(o)) return o.forEach(walk);
      if (o && typeof o === "object") {
        if (o.code && o.severity) {
          counts[o.severity] = (counts[o.severity] || 0) + 1;
          if (o.severity === "error") errors.push(`${o.code} ${o.selector || ""} @${o.time ?? "?"}s: ${String(o.message).slice(0, 140)}`);
          return;
        }
        Object.values(o).forEach(walk);
      }
    })(r);
    job.check = { ok: r.ok !== false && !errors.length, errors, counts };
  },
  async snapshot(job) {
    const s = readSong(job);
    const cs = job.build?.clip?.start ?? s.clip?.start ?? 0;
    const D = job.build?.duration ?? 10;
    const ts = (s.notes || []).map((n) => n.t).filter((t) => t != null).sort((a, b) => a - b);
    const at = [Math.min(1, D / 4)];
    for (const q of [0, 0.3, 0.6, 0.9]) if (ts.length) at.push(ts[Math.floor(q * (ts.length - 1))] - cs + 0.05);
    const dir = path.join(job.dir, "snaps");
    fs.rmSync(dir, { recursive: true, force: true });
    await run(job, "snapshot", "node", [HF, "snapshot", "--at", at.map((t) => Math.max(0, Math.min(D - 0.05, t)).toFixed(2)).join(","), "--no-end", "-o", dir], {
      cwd: path.join(job.dir, "project"),
    });
    job.snaps = fs.readdirSync(dir).filter((f) => f.endsWith(".png") || f.endsWith(".jpg")).sort();
    job.ver = (job.ver || 0) + 1;
  },
  async pdf(job) {
    const out = `${job.slug}-tab.pdf`;
    const r = await run(job, "tab pdf", "node", [path.join(SK, "tabpdf.mjs"), "song.json", "--out", out], { json: true });
    if (!r.ok) throw new Error(r.error || "PDF failed");
    job.pdf = out;
    job.ver = (job.ver || 0) + 1;
  },
  async render(job) {
    const out = path.join(job.dir, `${job.slug}.mp4`);
    await run(job, "hyperframes render", "node", [HF, "render", "-o", out], { cwd: path.join(job.dir, "project") });
    job.mp4 = path.basename(out);
    job.ver = (job.ver || 0) + 1;
  },
  async preview(job) {
    const r = await run(job, "hyperframes preview", "node", [HF, "preview", "--background", "project"]);
    const m = r.match(/https?:\/\/[^\s'")]+/);
    job.previewUrl = m ? m[0] : null;
  },
};

// ---------------------------------------------------------------- http helpers
function send(res, code, body, type = "application/json") {
  res.writeHead(code, { "content-type": type, "cache-control": "no-store" });
  res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
async function readForm(req) {
  const r = new Request("http://local/", { method: "POST", headers: req.headers, body: Readable.toWeb(req), duplex: "half" });
  return r.formData();
}
async function readJson(req) {
  let b = "";
  for await (const c of req) b += c;
  return b ? JSON.parse(b) : {};
}
async function saveUpload(file, dir, base) {
  const ext = (path.extname(file.name || "") || "").toLowerCase().replace(/[^.a-z0-9]/g, "");
  const name = `input/${base}${ext}`;
  fs.mkdirSync(path.join(dir, "input"), { recursive: true });
  fs.writeFileSync(path.join(dir, name), Buffer.from(await file.arrayBuffer()));
  return name;
}
const MIME = { ".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".mp4": "video/mp4", ".mp3": "audio/mpeg", ".json": "application/json", ".txt": "text/plain; charset=utf-8", ".html": "text/html; charset=utf-8" };
function serveFile(req, res, file) {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return send(res, 404, { error: "not found" });
  const size = fs.statSync(file).size;
  const type = MIME[path.extname(file).toLowerCase()] || "application/octet-stream";
  const range = req.headers.range && /bytes=(\d*)-(\d*)/.exec(req.headers.range);
  if (range) {
    const start = range[1] ? Number(range[1]) : 0;
    const end = range[2] ? Number(range[2]) : size - 1;
    res.writeHead(206, { "content-type": type, "content-range": `bytes ${start}-${end}/${size}`, "accept-ranges": "bytes", "content-length": end - start + 1 });
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { "content-type": type, "content-length": size, "accept-ranges": "bytes", "cache-control": "no-store" });
  fs.createReadStream(file).pipe(res);
}
const pub = (j) => {
  const { proc, log, ...rest } = j;
  return { ...rest, log: (log || "").slice(-5000) };
};
const num = (v) => {
  if (v == null || String(v).trim() === "") return null;
  const s = String(v).trim();
  if (s.includes(":")) {
    const [m, sec] = s.split(":");
    return Number(m) * 60 + Number(sec);
  }
  return Number(s);
};

// ---------------------------------------------------------------- tab from images (headless Claude agent)
// Photos / screenshots of a tab -> ASCII tab text (scripts/image2tab.mjs), shown for review before Cook.
const CLAUDE = CONFIG.claude;
const reads = new Map();
const RD = path.join(OUT, "_tabimages");
async function startRead(files, model) {
  const id = "rd" + Date.now().toString(36);
  const dir = path.join(RD, id);
  fs.mkdirSync(dir, { recursive: true });
  const imgs = [];
  for (const [i, f] of files.entries()) {
    const ext = (path.extname(f.name || "") || ".png").toLowerCase().replace(/[^.a-z0-9]/g, "");
    const name = path.join(dir, `page-${String(i + 1).padStart(2, "0")}${ext}`);
    fs.writeFileSync(name, Buffer.from(await f.arrayBuffer()));
    imgs.push(name);
  }
  const st = { id, status: "running", started: Date.now(), pages: imgs.length, text: null, meta: null, notes: 0, error: null };
  reads.set(id, st);
  const args = [path.join(SK, "image2tab.mjs"), ...imgs, "--out", path.join(dir, "tab.txt"), "--claude", CLAUDE];
  if (model) args.push("--model", model);
  const p = spawn("node", args, { cwd: dir, env: { ...process.env, PATH: `${path.dirname(process.execPath)}:${process.env.PATH}:/opt/homebrew/bin:/usr/local/bin` } });
  st.proc = p;
  let o = "";
  let e = "";
  p.stdout.on("data", (d) => (o += d));
  p.stderr.on("data", (d) => (e += d));
  p.on("close", (code) => {
    st.proc = null;
    if (st.status !== "running") return;
    let r = {};
    try {
      r = JSON.parse(o.slice(o.indexOf("{")));
    } catch {}
    if (r.ok) {
      st.status = "done";
      st.text = fs.readFileSync(r.out, "utf8");
      st.meta = r.meta || {};
      st.notes = r.notes;
      st.techniques = r.techniques;
      st.warnings = r.warnings || [];
    } else {
      st.status = "error";
      st.error = r.error || `the agent stopped (exit ${code}) ${e.slice(-300)}`;
    }
    st.finished = Date.now();
  });
  return st;
}
const pubRead = (r) => ({ id: r.id, status: r.status, pages: r.pages, elapsed: Math.round(((r.finished || Date.now()) - r.started) / 1000), text: r.text, meta: r.meta, notes: r.notes, techniques: r.techniques, warnings: r.warnings, error: r.error });

// ---------------------------------------------------------------- new video / re-run: read the form
const withCustom = (job, steps) => (job.opts.customPrompt ? steps.flatMap((x) => (x === "build" ? ["build", "custom"] : [x])) : steps);
const cookSteps = (job) => withCustom(job, job.opts.generate ? ["transcribe", "report", "build", "check", "snapshot", "pdf"] : ["parse", "sync", "build", "check", "snapshot", "pdf"]);

// "Use for every new video": keep the custom instructions in config.json (customPrompt)
function saveDefaultPrompt(text) {
  const f = path.join(SKILL_DIR, "config.json");
  let c = {};
  try {
    c = JSON.parse(fs.readFileSync(f, "utf8"));
  } catch {}
  c.customPrompt = text;
  fs.writeFileSync(f, JSON.stringify(c, null, 2) + "\n");
  CONFIG.customPrompt = text;
}

// Turns the form into { inputs, opts }. `prev` is the job being re-run: anything not sent again is kept.
async function jobFromForm(form, dir, prev) {
  const g = (k) => (form.get(k) == null ? "" : String(form.get(k)).trim());
  const has = (k) => {
    const f = form.get(k);
    return f && typeof f === "object" && f.size > 0 ? f : null;
  };
  const inputs = prev ? { ...prev.inputs } : {};
  fs.mkdirSync(path.join(dir, "input"), { recursive: true });

  // audio: a new upload, a new link download, or (re-run) the one already there
  const audio = has("audio");
  const fetched = fetches.get(g("audioFetch"));
  if (audio) {
    inputs.audio = await saveUpload(audio, dir, "audio");
    delete inputs.source;
  } else if (fetched) {
    if (fetched.status !== "done") return { error: "The link download hasn't finished yet." };
    const name = "input/audio" + path.extname(fetched.file);
    fs.copyFileSync(fetched.file, path.join(dir, name));
    inputs.audio = name;
    inputs.source = { url: fetched.url, from: fetched.from, to: fetched.to, title: fetched.title };
  } else if (!inputs.audio) return { error: "Add the song audio (upload a file or fetch it from a link)." };

  // tab: generate, a new file, pasted text, or (re-run) the file already there
  const generate = g("tabMode") === "generate";
  const tabFile = has("tab");
  const tabText = String(form.get("tabText") || "");
  if (generate) delete inputs.tab;
  else if (tabFile) inputs.tab = await saveUpload(tabFile, dir, "tab");
  else if (tabText.trim()) {
    fs.writeFileSync(path.join(dir, "input/tab.txt"), tabText);
    inputs.tab = "input/tab.txt";
  } else if (!inputs.tab) return { error: "Add a tab file, paste the tab, or choose Generate from audio." };

  for (const k of ["logo", "silhouette", "stem"]) {
    const f = has(k);
    if (f) {
      for (const old of fs.readdirSync(path.join(dir, "input")).filter((x) => x.startsWith(k + "."))) fs.rmSync(path.join(dir, "input", old), { force: true });
      inputs[k] = await saveUpload(f, dir, k);
      if (k === "silhouette") delete inputs.silhouettePng;
    } else if (g("remove_" + k) === "on") {
      delete inputs[k];
      if (k === "silhouette") delete inputs.silhouettePng;
    }
  }

  const opts = {
    title: g("title"),
    artist: g("artist"),
    section: g("section"),
    from: num(g("from")),
    to: num(g("to")),
    track: g("track") || (prev && !tabFile ? prev.opts.track ?? "" : ""),
    tuning: g("tuning") || "auto",
    countText: g("countIn") === "on" ? g("countText") || "Starts in" : "",
    quantize: g("quantize") === "on",
    pins: [],
    generate,
    guitarText: form.get("guitarText") == null ? null : g("guitarText"),
    comet: g("comet") !== "off",
    tabSource: g("tabSource") || (prev && !tabFile && !tabText.trim() ? prev.opts.tabSource ?? null : null),
    part: g("part") === "all" ? "all" : "lead",
    separator: g("separator") === "roformer" ? "roformer" : "demucs",
    customPrompt: String(form.get("customPrompt") || "").trim().slice(0, 4000),
  };
  if (g("customDefault") === "on") saveDefaultPrompt(opts.customPrompt);
  return { inputs, opts };
}

// ---------------------------------------------------------------- routes
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://local");
    const p = url.pathname;

    if (req.method === "GET" && (p === "/" || p === "/index.html")) return serveFile(req, res, path.join(HERE, "index.html"));

    if (req.method === "GET" && p === "/api/defaults") {
      return send(res, 200, { guitarText: CONFIG.style.guitarText ?? "", customPrompt: CONFIG.customPrompt ?? "", transcribe: !!(CONFIG.transcribePython && fs.existsSync(CONFIG.transcribePython)) });
    }

    if (req.method === "GET" && p === "/api/jobs") {
      return send(res, 200, [...jobs.values()].sort((a, b) => b.created - a.created).map((j) => ({ id: j.id, title: j.opts.title, status: j.status, created: j.created, mp4: j.mp4 })));
    }

    if (req.method === "POST" && p === "/api/fetch") {
      const b = await readJson(req);
      const url = String(b.url || "").trim();
      if (!/^https?:\/\/\S+$/i.test(url)) return send(res, 400, { error: "Paste a full link starting with https://" });
      const from = num(b.from);
      const to = num(b.to);
      if ((from != null && !(from >= 0)) || (to != null && !(to > 0))) return send(res, 400, { error: "From / to should look like 1:25 or 85." });
      if (from != null && to != null && to <= from) return send(res, 400, { error: "'To' must be after 'from'." });
      return send(res, 200, pubFetch(startFetch({ url, from, to })));
    }
    const fm = p.match(/^\/api\/fetch\/(dl\w+)(\/audio)?$/);
    if (fm) {
      const f = fetches.get(fm[1]);
      if (!f) return send(res, 404, { error: "download not found (the server may have restarted)" });
      if (fm[2]) return f.file ? serveFile(req, res, f.file) : send(res, 404, { error: "not ready" });
      if (req.method === "DELETE") {
        f.proc?.kill("SIGTERM");
        f.status = "error";
        f.error = "cancelled";
        return send(res, 200, { ok: true });
      }
      return send(res, 200, pubFetch(f));
    }

    if (req.method === "POST" && p === "/api/readtab") {
      const form = await readForm(req);
      const files = form.getAll("images").filter((f) => f && f.size && /\.(png|jpe?g|webp|gif|heic|bmp)$/i.test(f.name || ""));
      if (!files.length) return send(res, 400, { error: "Add one or more tab images (png / jpg / webp)." });
      if (files.length > 12) return send(res, 400, { error: "At most 12 pages at a time." });
      const model = String(form.get("model") || "").trim();
      if (model && !/^[\w.\-\[\]]+$/.test(model)) return send(res, 400, { error: "bad model name" });
      return send(res, 200, pubRead(await startRead(files, model)));
    }
    const rm = p.match(/^\/api\/readtab\/(rd\w+)$/);
    if (rm) {
      const r = reads.get(rm[1]);
      if (!r) return send(res, 404, { error: "not found (the server may have restarted)" });
      if (req.method === "DELETE") {
        r.status = "error";
        r.error = "cancelled";
        r.proc?.kill("SIGTERM");
        return send(res, 200, { ok: true });
      }
      return send(res, 200, pubRead(r));
    }

    if (req.method === "POST" && p === "/api/tracks") {
      const form = await readForm(req);
      const file = form.get("tab");
      if (!file || !SCORE_EXT.test(file.name || "")) return send(res, 200, []);
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tabui-"));
      const f = path.join(tmp, "tab" + path.extname(file.name).toLowerCase());
      fs.writeFileSync(f, Buffer.from(await file.arrayBuffer()));
      const out = await new Promise((resolve) => {
        const c = spawn("node", [path.join(SK, "tab2json.mjs"), f, "--list-tracks"]);
        let o = "";
        c.stdout.on("data", (d) => (o += d));
        c.on("close", () => resolve(o));
      });
      fs.rmSync(tmp, { recursive: true, force: true });
      try {
        return send(res, 200, JSON.parse(out.slice(out.indexOf("["))));
      } catch {
        return send(res, 200, []);
      }
    }

    if (req.method === "POST" && p === "/api/jobs") {
      const form = await readForm(req);
      const title = String(form.get("title") || "").trim();
      if (!title) return send(res, 400, { error: "Add a title." });
      const slug = slugify(title);
      const id = `${slug}-${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "")}`;
      const dir = path.join(OUT, id);
      const got = await jobFromForm(form, dir, null);
      if (got.error) return send(res, 400, { error: got.error });
      const job = { id, slug, dir, created: Date.now(), status: "new", ...got, log: "", steps: [] };
      jobs.set(id, job);
      save(job);
      pipeline(job, cookSteps(job));
      return send(res, 200, { id });
    }

    // edit a finished (or failed / stopped) video and cook it again in the same folder.
    // Files that are not sent again are kept; remove_<kind>=on drops the logo / silhouette / stem.
    const rr = p.match(/^\/api\/jobs\/([\w-]+)\/rerun$/);
    if (req.method === "POST" && rr) {
      const job = jobs.get(rr[1]);
      if (!job) return send(res, 404, { error: "no such video" });
      if (job.status === "running") return send(res, 409, { error: "Still cooking. Stop it first or wait." });
      const form = await readForm(req);
      if (!String(form.get("title") || "").trim()) return send(res, 400, { error: "Add a title." });
      const got = await jobFromForm(form, job.dir, job);
      if (got.error) return send(res, 400, { error: got.error });
      job.inputs = got.inputs;
      job.opts = got.opts;
      job.shiftTotal = 0;
      for (const k of ["sync", "parse", "transcribe", "check", "build", "snaps", "pdf", "custom"]) delete job[k];
      if (job.mp4) {
        job.oldMp4 = job.mp4; // the file stays on disk until the next render replaces it
        job.mp4 = null;
      }
      job.ver = (job.ver || 0) + 1;
      job.reruns = (job.reruns || 0) + 1;
      logTo(job, `\n==== re-run ${job.reruns} (${new Date().toLocaleString()}) ====\n`);
      save(job);
      pipeline(job, cookSteps(job));
      return send(res, 200, { id: job.id });
    }

    const m = p.match(/^\/api\/jobs\/([\w-]+)(?:\/(\w+))?$/);
    if (m) {
      const job = jobs.get(m[1]);
      if (!job) return send(res, 404, { error: "no such video" });
      const action = m[2];
      if (req.method === "GET" && !action) return send(res, 200, pub(job));
      if (req.method !== "POST") return send(res, 405, { error: "method" });
      if (job.status === "running" && action !== "stop") return send(res, 409, { error: "Still working on the last step." });
      const body = await readJson(req);
      if (action === "shift") {
        const by = Number(body.by);
        if (!by || Math.abs(by) > 5) return send(res, 400, { error: "Shift by a few hundredths of a second, e.g. 0.05." });
        job.opts.shiftBy = by;
        pipeline(job, withCustom(job, ["shift", "build", "check", "snapshot", "pdf"]));
      } else if (action === "resync") {
        if ("from" in body) job.opts.from = num(body.from);
        if ("to" in body) job.opts.to = num(body.to);
        if ("quantize" in body) job.opts.quantize = !!body.quantize;
        if ("pins" in body) job.opts.pins = String(body.pins || "").split(/[\s,]+/).filter((x) => /^\d+=\d+(\.\d+)?$/.test(x));
        job.shiftTotal = 0;
        pipeline(job, withCustom(job, ["sync", "build", "check", "snapshot", "pdf"]));
      } else if (action === "pdf") {
        pipeline(job, ["pdf"]);
      } else if (action === "render") {
        pipeline(job, ["render"]);
      } else if (action === "preview") {
        pipeline(job, ["preview"]);
      } else if (action === "stop") {
        job.proc?.kill("SIGTERM");
      } else return send(res, 404, { error: "unknown action" });
      return send(res, 200, { ok: true });
    }

    const f = p.match(/^\/files\/([\w-]+)\/(.+)$/);
    if (req.method === "GET" && f) {
      const job = jobs.get(f[1]);
      if (!job) return send(res, 404, { error: "no such video" });
      const file = path.resolve(job.dir, decodeURIComponent(f[2]));
      if (!file.startsWith(path.resolve(job.dir) + path.sep)) return send(res, 403, { error: "nope" });
      return serveFile(req, res, file);
    }

    send(res, 404, { error: "not found" });
  } catch (e) {
    console.error(e);
    send(res, 500, { error: String(e.message || e) });
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Guitar tab video UI: http://localhost:${PORT}`);
  console.log(`Videos are saved in ${OUT}`);
});
