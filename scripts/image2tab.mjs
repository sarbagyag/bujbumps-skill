#!/usr/bin/env node
// Read guitar tab from images (screenshots, scans, phone photos) with a headless Claude agent and write
// it as ASCII tab in the conventions tab2json understands.
//
//   node image2tab.mjs page1.png [page2.jpg ...] --out tab.txt [--model sonnet|opus|...] [--claude PATH]
//
// The agent may only use the Read tool, and only on the images' folder. Several images are pages in order.
// Prints JSON: { ok, out, notes (as parsed by tab2json), meta: {title, artist, tuning, tempo}, warnings }.
// Uses the person's Claude Code login / plan.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opt = (n, d) => (argv.includes("--" + n) ? argv[argv.indexOf("--" + n) + 1] : d);
const flagVals = new Set(["--out", "--model", "--claude"].flatMap((f) => (argv.includes(f) ? [argv.indexOf(f), argv.indexOf(f) + 1] : [])));
const images = argv.filter((a, i) => !flagVals.has(i) && !a.startsWith("--")).map((p) => path.resolve(p));
if (!images.length) {
  console.log("usage: node image2tab.mjs page1.png [page2.png ...] --out tab.txt [--model NAME]");
  process.exit(1);
}
for (const im of images) if (!fs.existsSync(im)) fail(`image not found: ${im}`);
const out = path.resolve(opt("out", "tab.txt"));
const claude = opt("claude", process.env.CLAUDE_BIN || "claude");
const model = opt("model");

const dirs = [...new Set(images.map((p) => path.dirname(p)))];
const list = images.map((p, i) => `${i + 1}. ${p}`).join("\n");
const prompt = `You are transcribing guitar tablature from images into plain-text ASCII tab.

Read every image below with the Read tool, in this order (they are consecutive pages of one piece):
${list}

Write the tab for the GUITAR part shown (if several instruments are shown, use the lead / solo guitar
tab staff; ignore bass, drums, vocals and standard-notation staves except to read rhythm).

Output format (exactly this, nothing else outside the markers):

===META===
{"title": "...", "artist": "...", "tuning": "E A D G B E", "tempo": 120, "notes": "anything unclear"}
===TAB===
<the ASCII tab>
===END===

Use null in META for anything not printed in the images. "tuning" low string to high string as printed
(e.g. "D A D G B E", "Eb Ab Db Gb Bb Eb"); assume standard if nothing is printed.

ASCII tab rules (a parser reads this, follow them exactly):
- Systems of 6 lines, highest string first, each line starts with its string name and "|":
  e|  B|  G|  D|  A|  E|  (use the printed tuning's names, e.g. D| for drop D's 6th string; lowercase only the 1st).
- Every line of a system has the same length; simultaneous notes (chords) are in the same column.
- "|" for bar lines, placed in the same column on all 6 lines. Keep the bars in the original order; 3-4 bars per system.
- Fill gaps with "-". Space notes by their RHYTHM: a 16th note = 2 dashes after the note, an 8th = 4, a quarter = 8,
  a half = 16 (count from the start of the note). If no rhythm is shown, copy the image's horizontal spacing.
- Two-digit frets take two columns; keep the following spacing so columns still line up.
- Techniques: 7b9 bend (9 = the pitch reached: half step = +1, full = +2), 7b9r7 bend and release,
  "(7)" right after a bent 7 on the same string = held bend (write "(7)r7" if it is released there),
  5h7 hammer-on, 7p5 pull-off, 5/7 slide up, 7\\5 slide down, 9~~~~ vibrato (tildes cover its length),
  <12> natural harmonic, x dead note, t12 tap, (5) ghost note.
- Palm mute: on the line directly ABOVE the system, write PM---- starting at the first palm-muted column and
  ending at the last (spaces elsewhere).
- Repeats: write the repeated bars out in full as many times as they are played (e.g. "x3" or repeat signs).
- Ignore fingering numbers, chord diagrams, lyrics and section names (you may put a section name on its own
  line between systems, it is ignored).
- If something is unreadable, make your best guess and mention it in META "notes". Never invent extra bars.`;

const args = ["-p", prompt, "--output-format", "json", "--allowedTools", "Read", ...dirs.flatMap((d) => ["--add-dir", d])];
if (model) args.push("--model", model);
const r = spawnSync(claude, args, { cwd: dirs[0], encoding: "utf8", timeout: 15 * 60 * 1000, maxBuffer: 64 * 1024 * 1024 });
if (r.error) fail(r.error.code === "ENOENT" ? "Claude Code CLI not found (install it or pass --claude PATH)" : r.error.message);
let text = r.stdout || "";
try {
  const j = JSON.parse(text);
  if (j.is_error) fail(`agent error: ${String(j.result || j.subtype).slice(0, 300)}`);
  text = j.result || "";
} catch {
  // not JSON: keep raw text
}
const metaRaw = between(text, "===META===", "===TAB===");
const tab = between(text, "===TAB===", "===END===");
if (!tab || !/[|]/.test(tab)) fail("the agent did not return a tab", (text || r.stderr || "").slice(-600));
let meta = {};
try {
  meta = JSON.parse(metaRaw.trim());
} catch {}
const header = [meta.title && `${meta.title}${meta.artist ? " - " + meta.artist : ""}`, meta.tuning && `Tuning: ${meta.tuning}`, meta.tempo && `Tempo: ${meta.tempo}`]
  .filter(Boolean)
  .join("\n");
fs.writeFileSync(out, (header ? header + "\n\n" : "") + tab.replace(/^\n+|\s+$/g, "") + "\n");

// check that it parses
const tmp = path.join(os.tmpdir(), `image2tab-${process.pid}.json`);
const pr = spawnSync("node", [path.join(HERE, "tab2json.mjs"), out, "--out", tmp], { encoding: "utf8" });
let parsed = {};
try {
  parsed = JSON.parse(pr.stdout.slice(pr.stdout.indexOf("{")));
} catch {}
fs.rmSync(tmp, { force: true });
console.log(JSON.stringify({ ok: true, out, notes: parsed.notes ?? 0, bars: parsed.bars ?? 0, techniques: parsed.techniques || {}, meta, warnings: parsed.warnings || [] }, null, 2));

function between(s, a, b) {
  const i = s.indexOf(a);
  if (i < 0) return "";
  const j = s.indexOf(b, i + a.length);
  return s.slice(i + a.length, j < 0 ? undefined : j).replace(/^\s*```[a-z]*\n?|```\s*$/g, "");
}
function fail(msg, detail) {
  console.log(JSON.stringify({ ok: false, error: msg, detail }));
  process.exit(1);
}
