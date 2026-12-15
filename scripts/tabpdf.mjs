#!/usr/bin/env node
// Printable tab sheet (PDF) from a timed song.json: the same notes the video shows.
//
//   node tabpdf.mjs song.json --out tab.pdf [--html tab.html] [--bars-per-line auto|N] [--chrome PATH]
//
// White A4 pages: title block (title, artist · section, tuning, tempo), systems of bars with a TAB clef,
// fret numbers placed by their timing inside each bar (snapped to a 16th grid), and standard tab marks:
// H/P arcs, slides, bend arrows with amount, release, pre-bend, vibrato, P.M. brackets, ties (n), ghost (n),
// dead x, harmonics <n>, taps T, bar numbers, page numbers. Rendered with headless Chrome (no extra installs).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const argv = process.argv.slice(2);
if (!argv.length || argv.includes("-h") || argv.includes("--help")) {
  console.log("usage: node tabpdf.mjs song.json --out tab.pdf [--html tab.html] [--bars-per-line auto|N]");
  process.exit(argv.length ? 0 : 1);
}
const opt = (n, d) => (argv.includes("--" + n) ? argv[argv.indexOf("--" + n) + 1] : d);
const songPath = path.resolve(argv[0]);
const song = JSON.parse(fs.readFileSync(songPath, "utf8"));
const outPdf = path.resolve(opt("out", path.join(path.dirname(songPath), "tab.pdf")));
const outHtml = opt("html") ? path.resolve(opt("html")) : null;
const bplOpt = opt("bars-per-line", "auto");

const NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const r1 = (v) => Math.round(v * 10) / 10;

// ---------------------------------------------------------------- notes, bars, tempo
const notes = (song.notes || []).filter((n) => n.t != null && n.s && n.f != null).sort((a, b) => a.t - b.t || a.s - b.s);
if (!notes.length) {
  console.log(JSON.stringify({ ok: false, error: "song.json has no timed notes (run sync.py align first)" }));
  process.exit(1);
}
notes.forEach((n, i) => (n.i = i));
const nStr = Math.max(6, ...notes.map((n) => n.s));
const tuning = (song.tuning || ["E4", "B3", "G3", "D3", "A2", "E2"]).slice(0, nStr);
const strLabels = (song.stringNames || tuning.map((t) => t.replace(/\d+$/, ""))).map((x, i) => (i === 0 ? x.toLowerCase() : x));

let bars = (song.bars || []).filter((b) => typeof b === "number").sort((a, b) => a - b);
const lastT = notes[notes.length - 1].t;
let barLen = bars.length > 1 ? median(bars.slice(1).map((b, i) => b - bars[i])) : null;
const srcTempo = song.source?.tempo;
if (!barLen) barLen = srcTempo ? 240 / srcTempo : 2.0;
if (!bars.length || bars[0] > notes[0].t + 0.05) {
  const b0 = bars.length ? bars[0] : notes[0].t;
  const pre = [];
  for (let b = b0 - barLen; b > notes[0].t - barLen - 0.05; b -= barLen) pre.unshift(b);
  bars = [...pre.filter((b) => b <= notes[0].t + 0.05), ...bars];
  if (!bars.length) bars = [notes[0].t];
}
while (bars[bars.length - 1] + barLen <= lastT + 0.05) bars.push(bars[bars.length - 1] + barLen);
const measures = bars.map((b, i) => ({ i, t0: b, t1: bars[i + 1] ?? b + barLen, notes: [] }));
for (const n of notes) {
  let k = measures.findIndex((m) => n.t >= m.t0 - 0.03 && n.t < m.t1 - 0.03);
  if (k < 0) k = n.t < measures[0].t0 ? 0 : measures.length - 1;
  measures[k].notes.push(n);
}
while (measures.length && !measures[measures.length - 1].notes.length) measures.pop();
const tempo = srcTempo || (barLen ? 240 / barLen : null);

function median(a) {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
}

// ---------------------------------------------------------------- layout
const PAGE_W = 794; // A4 at 96 dpi
const MARGIN = 54;
const W = PAGE_W - 2 * MARGIN;
const GUTTER = 38; // TAB clef + string names
const GAP = 13; // between strings
const STAFF_H = GAP * (nStr - 1);
const ABOVE = 48; // room for bar numbers, bends, vibrato, H-P letters
const BELOW = 26; // room for P.M.
const SYS_H = ABOVE + STAFF_H + BELOW;

// how much room each bar wants: its distinct onsets
for (const m of measures) {
  const on = new Set(m.notes.map((n) => Math.round(((n.t - m.t0) / (m.t1 - m.t0)) * 16)));
  m.want = Math.max(80, 26 + on.size * 19);
}
const lines = [];
{
  let cur = [];
  let w = 0;
  const fixed = bplOpt !== "auto" ? Math.max(1, Number(bplOpt)) : null;
  for (const m of measures) {
    if (cur.length && (fixed ? cur.length >= fixed : w + m.want > W - GUTTER)) {
      lines.push(cur);
      cur = [];
      w = 0;
    }
    cur.push(m);
    w += m.want;
  }
  if (cur.length) lines.push(cur);
}

// x position of every note
const pos = new Map(); // note index -> {x, y, line}
lines.forEach((line, li) => {
  const total = line.reduce((a, m) => a + m.want, 0);
  // the last line is not stretched past natural width when it is short
  const scale = li === lines.length - 1 && total < (W - GUTTER) * 0.7 ? 1 : (W - GUTTER) / total;
  let x = GUTTER;
  for (const m of line) {
    m.x0 = x;
    m.w = m.want * scale;
    m.x1 = x + m.w;
    const inner = m.w - 22;
    const used = new Map(); // string -> last x
    for (const n of m.notes) {
      const frac = Math.min(15.5, Math.max(0, Math.round(((n.t - m.t0) / (m.t1 - m.t0)) * 16))) / 16;
      let nx = m.x0 + 12 + frac * inner;
      const prev = used.get(n.s);
      if (prev != null && nx - prev < 15) nx = prev + 15;
      used.set(n.s, nx);
      pos.set(n.i, { x: nx, y: ABOVE + (n.s - 1) * GAP, line: li, m });
    }
    x = m.x1;
  }
  line.width = x;
});

// ---------------------------------------------------------------- drawing
const bendWord = (b) => (b === 0.5 ? "½" : b === 1 ? "full" : b === 1.5 ? "1½" : b === 2 ? "2" : String(b));
const svgs = lines.map(() => []);
const ann = lines.map(() => ({ topY: [] }));
const prevOnString = new Map();
let pmRun = [];

function flushPM() {
  if (!pmRun.length) return;
  // split the run by line
  const byLine = new Map();
  for (const n of pmRun) {
    const p = pos.get(n.i);
    if (!byLine.has(p.line)) byLine.set(p.line, []);
    byLine.get(p.line).push(p.x);
  }
  let first = true;
  for (const [li, xs] of byLine) {
    const x0 = Math.min(...xs) - 6;
    const x1 = Math.max(...xs) + 8;
    const y = ABOVE + STAFF_H + 16;
    const label = first ? "P.M." : "";
    svgs[li].push(`<text x="${r1(x0)}" y="${y + 3}" class="pm">${label}</text>`);
    const lx0 = first ? x0 + 25 : x0;
    if (x1 > lx0) svgs[li].push(`<line x1="${r1(lx0)}" y1="${y}" x2="${r1(Math.max(lx0 + 6, x1))}" y2="${y}" class="pmline"/><line x1="${r1(Math.max(lx0 + 6, x1))}" y1="${y - 4}" x2="${r1(Math.max(lx0 + 6, x1))}" y2="${y + 1}" class="pmline solid"/>`);
    first = false;
  }
  pmRun = [];
}

notes.forEach((n, idx) => {
  const p = pos.get(n.i);
  const S = svgs[p.line];
  const { x, y } = p;
  const next = notes.slice(idx + 1).find((q) => q.t > n.t + 0.01);
  const nextX = next && pos.get(next.i).line === p.line ? pos.get(next.i).x : p.m.x1 - 4;

  // palm mute runs
  if (n.pm) pmRun.push(n);
  else flushPM();

  // label
  let txt = n.x ? "x" : String(n.f);
  if (n.harm) txt = `<${n.f}>`;
  if (n.tie || n.ghost) txt = `(${n.f})`;
  const wTxt = txt.length * 6.6 + 4;
  S.push(`<rect x="${r1(x - wTxt / 2)}" y="${y - 7}" width="${r1(wTxt)}" height="14" class="bg"/>`);
  S.push(`<text x="${r1(x)}" y="${y + 4}" class="fret${n.tie ? " tie" : ""}">${esc(txt)}</text>`);
  if (n.tap) S.push(`<text x="${r1(x)}" y="${ABOVE - 8}" class="tech">T</text>`);

  // legato / slide from the previous note on this string
  const pv = prevOnString.get(n.s);
  if (pv && (n.h || n.p || n.slide)) {
    const pp = pos.get(pv.i);
    if (pp.line === p.line && x - pp.x < 160) {
      if (n.h || n.p) {
        const xa = pp.x + 3;
        const xb = x - 3;
        const ya = y - 8;
        const top = ya - Math.min(9, 4 + (xb - xa) * 0.12);
        S.push(`<path d="M${r1(xa)} ${ya} Q${r1((xa + xb) / 2)} ${r1(top - 3)} ${r1(xb)} ${ya}" class="arc"/>`);
        S.push(`<text x="${r1((xa + xb) / 2)}" y="${r1(top - 4)}" class="hp">${n.h ? "H" : "P"}</text>`);
      } else {
        const up = n.f > pv.f;
        S.push(`<line x1="${r1(pp.x + 7)}" y1="${y + (up ? 4 : -4)}" x2="${r1(x - 7)}" y2="${y + (up ? -4 : 4)}" class="slide"/>`);
      }
    }
  }
  prevOnString.set(n.s, n);

  // bends
  if (n.bend && !n.tie) {
    const topY = ABOVE - 18;
    const word = bendWord(n.bend);
    if (n.pre) {
      S.push(`<line x1="${r1(x)}" y1="${y - 8}" x2="${r1(x)}" y2="${topY + 3}" class="bend"/>${arrow(x, topY, "up")}`);
      S.push(`<text x="${r1(x)}" y="${topY - 4}" class="bendw">${word}</text>`);
      if (n.release) {
        const xr = Math.min(nextX - 6, x + 26);
        S.push(`<path d="M${r1(x)} ${topY + 2} Q${r1(xr)} ${topY + 2} ${r1(xr)} ${y - 9}" class="bend"/>${arrow(xr, y - 9, "down")}`);
      }
    } else {
      const xb = Math.min(nextX - 8, x + 16);
      S.push(`<path d="M${r1(x + 7)} ${y} Q${r1(xb)} ${y} ${r1(xb)} ${topY + 3}" class="bend"/>${arrow(xb, topY, "up")}`);
      S.push(`<text x="${r1(xb)}" y="${topY - 4}" class="bendw">${word}</text>`);
      if (n.release) {
        const xr = Math.min(nextX - 6, xb + 22);
        if (xr > xb + 6) S.push(`<path d="M${r1(xb)} ${topY + 2} Q${r1(xr)} ${topY + 2} ${r1(xr)} ${y - 9}" class="bend"/>${arrow(xr, y - 9, "down")}`);
      } else if (next && n.hold) {
        // held bend: dashed line on top
        const xh = Math.min(nextX - 6, xb + Math.max(14, (nextX - xb) * 0.7));
        if (xh > xb + 10) S.push(`<line x1="${r1(xb + 4)}" y1="${topY + 1}" x2="${r1(xh)}" y2="${topY + 1}" class="hold"/>`);
      }
    }
  }
  if (n.tie && n.bend) {
    const topY = ABOVE - 18;
    if (n.release) {
      const xr = Math.min(nextX - 6, x + 20);
      S.push(`<path d="M${r1(x - 6)} ${topY + 2} Q${r1(xr)} ${topY + 2} ${r1(xr)} ${y - 9}" class="bend"/>${arrow(xr, y - 9, "down")}`);
    } else S.push(`<line x1="${r1(x - 14)}" y1="${topY + 1}" x2="${r1(Math.min(nextX - 6, x + 18))}" y2="${topY + 1}" class="hold"/>`);
  }

  // vibrato
  if (n.vib && !n.bend) {
    const x0 = x + 6;
    const x1 = Math.max(x0 + 18, Math.min(nextX - 4, x0 + 70));
    const yv = ABOVE - 9;
    let d = `M${r1(x0)} ${yv}`;
    for (let xx = x0, k = 0; xx < x1; xx += 4, k++) d += ` L${r1(xx + 2)} ${yv + (k % 2 ? 2.4 : -2.4)}`;
    S.push(`<path d="${d}" class="vib"/>`);
  }
});
flushPM();

function arrow(x, y, dir) {
  return dir === "up"
    ? `<path d="M${r1(x - 3.2)} ${r1(y + 5)} L${r1(x)} ${r1(y)} L${r1(x + 3.2)} ${r1(y + 5)} Z" class="ah"/>`
    : `<path d="M${r1(x - 3.2)} ${r1(y - 5)} L${r1(x)} ${r1(y)} L${r1(x + 3.2)} ${r1(y - 5)} Z" class="ah"/>`;
}

// staff, bar lines, clef, bar numbers
const systemSvgs = lines.map((line, li) => {
  const right = line.width;
  const s = [];
  for (let k = 0; k < nStr; k++) s.push(`<line x1="0" y1="${ABOVE + k * GAP}" x2="${r1(right)}" y2="${ABOVE + k * GAP}" class="str"/>`);
  s.push(`<line x1="0.5" y1="${ABOVE}" x2="0.5" y2="${ABOVE + STAFF_H}" class="barl"/>`);
  for (const m of line) {
    s.push(`<line x1="${r1(m.x1)}" y1="${ABOVE}" x2="${r1(m.x1)}" y2="${ABOVE + STAFF_H}" class="barl${m === measures[measures.length - 1] ? " end" : ""}"/>`);
    s.push(`<text x="${r1(m.x0 + 2)}" y="9" class="barno">${m.i + 1}</text>`);
  }
  if (line.includes(measures[measures.length - 1])) {
    const xe = line[line.length - 1].x1;
    s.push(`<line x1="${r1(xe - 3.5)}" y1="${ABOVE}" x2="${r1(xe - 3.5)}" y2="${ABOVE + STAFF_H}" class="barl"/><line x1="${r1(xe)}" y1="${ABOVE}" x2="${r1(xe)}" y2="${ABOVE + STAFF_H}" class="barl thick"/>`);
  }
  // clef / string names
  if (li === 0) strLabels.forEach((l, k) => s.push(`<text x="-4" y="${ABOVE + k * GAP + 3.5}" class="sname">${esc(l)}</text>`));
  const cy = ABOVE + STAFF_H / 2;
  ["T", "A", "B"].forEach((c, k) => s.push(`<text x="17" y="${r1(cy - 13 + k * 13 + 4.5)}" class="clef">${c}</text>`));
  // white-out the strings behind the clef
  s.unshift(`<rect x="10" y="${ABOVE + 2}" width="15" height="${STAFF_H - 4}" fill="#fff"/>`);
  return `<svg class="sys" viewBox="-14 0 ${W + 14} ${SYS_H}" width="${W + 14}" height="${SYS_H}">${s.join("")}${svgs[li].join("")}</svg>`;
});

// ---------------------------------------------------------------- page
const tunName = song.source?.tuning || tuningLabel(tuning);
function tuningLabel(t) {
  const std = ["E4", "B3", "G3", "D3", "A2", "E2"];
  if (t.join() === std.join()) return "Standard";
  return "Custom";
}
const tunNotes = [...tuning].reverse().map((x) => x.replace(/\d+$/, "")).join(" ");
const subtitle = song.subtitle || [song.artist, song.section].filter(Boolean).join(" · ");
const auto = song.source?.kind === "audio";
const meta = [
  `Tuning: <b>${esc(tunName)}</b> <span class="mono">(${esc(tunNotes)})</span>`,
  tempo ? `Tempo: <b>~${Math.round(tempo)} BPM</b>` : "",
  `${measures.length} bars`,
].filter(Boolean);
const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(song.title || "Tab")}</title>
<style>
  @page { size: A4; margin: 14mm 0 14mm 0;
    @bottom-center { content: "${esc((song.title || "Tab").replace(/"/g, ""))}  ·  " counter(page) " / " counter(pages); font: 8.5pt -apple-system, Helvetica, Arial, sans-serif; color: #888; } }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: -apple-system, "Helvetica Neue", Helvetica, Arial, sans-serif; color: #111; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .page { width: ${PAGE_W}px; padding: 0 ${MARGIN - 14}px 0 ${MARGIN - 14}px; }
  header { text-align: center; padding: 6px 0 14px; border-bottom: 1.5px solid #111; margin: 0 14px 18px; }
  h1 { font-size: 27px; margin: 0; letter-spacing: .2px; }
  .sub { font-size: 14px; color: #444; margin-top: 3px; }
  .meta { display: flex; justify-content: center; gap: 22px; font-size: 11.5px; color: #333; margin-top: 10px; }
  .mono { font-family: Menlo, monospace; font-size: 10.5px; color: #555; }
  .note { font-size: 10px; color: #8a5a00; margin-top: 6px; }
  .sys { display: block; break-inside: avoid; margin-bottom: 8px; overflow: visible; }
  .str { stroke: #9a9a9a; stroke-width: .7; }
  .barl { stroke: #222; stroke-width: 1; } .barl.thick { stroke-width: 3; }
  .bg { fill: #fff; }
  .fret { font: 700 11.5px -apple-system, "Helvetica Neue", Helvetica, Arial, sans-serif; text-anchor: middle; fill: #111; }
  .fret.tie { fill: #555; font-weight: 600; }
  .clef { font: 800 12px Helvetica, Arial, sans-serif; text-anchor: middle; fill: #111; }
  .sname { font: 600 8.5px Helvetica, Arial, sans-serif; text-anchor: end; fill: #777; }
  .barno { font: 600 8.5px Helvetica, Arial, sans-serif; fill: #999; }
  .arc { fill: none; stroke: #222; stroke-width: .9; }
  .hp { font: 700 8px Helvetica, Arial, sans-serif; text-anchor: middle; fill: #222; }
  .slide { stroke: #222; stroke-width: 1.1; }
  .bend { fill: none; stroke: #111; stroke-width: 1.1; }
  .ah { fill: #111; }
  .bendw { font: 700 8.5px Helvetica, Arial, sans-serif; text-anchor: middle; fill: #111; }
  .hold { stroke: #111; stroke-width: 1; stroke-dasharray: 3 2.5; }
  .vib { fill: none; stroke: #111; stroke-width: 1.1; stroke-linejoin: round; }
  .pm { font: 700 8.5px Helvetica, Arial, sans-serif; fill: #111; }
  .pmline { stroke: #111; stroke-width: .9; stroke-dasharray: 3 2.5; } .pmline.solid { stroke-dasharray: none; }
  .tech { font: 700 8.5px Helvetica, Arial, sans-serif; text-anchor: middle; fill: #111; }
  footer { font-size: 9px; color: #999; text-align: center; margin-top: 16px; }
</style></head><body><div class="page">
<header>
  <h1>${esc(song.title || "Untitled")}</h1>
  ${subtitle ? `<div class="sub">${esc(subtitle)}</div>` : ""}
  <div class="meta">${meta.map((m) => `<span>${m}</span>`).join("")}</div>
  ${auto ? `<div class="note">Auto-transcribed from the recording: a draft. Check octaves, strings and techniques by ear.</div>` : ""}
</header>
${systemSvgs.join("\n")}
<footer>Fret numbers are placed by timing within each bar (16th-note grid). H hammer-on · P pull-off · / \\ slide · ↑ bend · ~ vibrato · P.M. palm mute · (n) tied/ghost · x dead · &lt;n&gt; harmonic</footer>
</div></body></html>`;

// ---------------------------------------------------------------- render
// temp files (html + a throwaway Chrome profile) go next to the PDF, not the system temp disk
const tmpDir = fs.mkdtempSync(path.join(path.dirname(outPdf), ".tabpdf-"));
const htmlPath = outHtml || path.join(tmpDir, "tab.html");
fs.writeFileSync(htmlPath, html);
const chrome = opt("chrome", process.env.CHROME || findChrome());
if (!chrome) {
  console.log(JSON.stringify({ ok: false, error: "Chrome not found (set --chrome PATH)", html: htmlPath }));
  process.exit(1);
}
const r = spawnSync(chrome, [
  "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", `--user-data-dir=${path.join(tmpDir, "profile")}`,
  "--no-pdf-header-footer", `--print-to-pdf=${outPdf}`, "file://" + htmlPath,
], { encoding: "utf8", timeout: 120000 });
fs.rmSync(tmpDir, { recursive: true, force: true });
if (!fs.existsSync(outPdf)) {
  console.log(JSON.stringify({ ok: false, error: "Chrome did not write the PDF", stderr: (r.stderr || "").slice(-500) }));
  process.exit(1);
}
console.log(JSON.stringify({ ok: true, out: outPdf, html: outHtml, bars: measures.length, systems: lines.length, notes: notes.length }, null, 2));

function findChrome() {
  const c = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser",
  ];
  return c.find((p) => fs.existsSync(p));
}
