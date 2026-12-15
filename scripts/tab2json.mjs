#!/usr/bin/env node
// Convert a guitar tab into a draft song.json (notes without audio times yet).
//
//   node tab2json.mjs <tab-file> --out song.json [--audio song.mp3] [--title ..] [--artist ..]
//                     [--section "Guitar Solo"] [--logo logo.png] [--track N] [--list-tracks]
//                     [--from-bar N] [--to-bar M]
//
// Inputs:
//   ASCII tab (.txt .tab .md or anything text)      -> notes carry `col` (column order, no rhythm)
//   Guitar Pro (.gp .gp3 .gp4 .gp5 .gpx), MusicXML (.xml .musicxml), AlphaTex (.tex .atex .alphatex)
//                                                  -> notes carry `beat` (quarter notes) and `ts` (score seconds)
// sync.py then turns `col` / `ts` into real audio times `t`.
import fs from "node:fs";
import path from "node:path";

const argv = process.argv.slice(2);
const opt = (name, def) => {
  const i = argv.indexOf("--" + name);
  return i >= 0 ? argv[i + 1] : def;
};
const flag = (name) => argv.includes("--" + name);
if (!argv.length || flag("help")) {
  console.log(fs.readFileSync(new URL(import.meta.url)).toString().split("\n").slice(1, 14).join("\n"));
  process.exit(0);
}
const inPath = path.resolve(argv[0]);
const outPath = path.resolve(opt("out", "song.json"));
const ext = path.extname(inPath).toLowerCase();
const SCORE_EXT = [".gp", ".gp3", ".gp4", ".gp5", ".gpx", ".xml", ".musicxml", ".mxl", ".tex", ".atex", ".alphatex"];

const STANDARD = [64, 59, 55, 50, 45, 40]; // MIDI, string 1 (high e) .. 6 (low E)
const NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const midiName = (m) => NAMES[m % 12] + (Math.floor(m / 12) - 1);

let result;
if (SCORE_EXT.includes(ext)) result = await fromScore(inPath);
else result = fromAscii(fs.readFileSync(inPath, "utf8"));

const song = {
  title: opt("title", result.title || path.basename(inPath, ext)),
  artist: opt("artist", result.artist || ""),
  section: opt("section", "Guitar Solo"),
  audio: opt("audio") ? path.relative(path.dirname(outPath), path.resolve(opt("audio"))) : "",
  ...(opt("logo") ? { logo: path.relative(path.dirname(outPath), path.resolve(opt("logo"))) } : {}),
  countIn: argv.includes("--count-text") ? { text: opt("count-text", "Solo starts in") } : false,
  tuning: result.tuning.map(midiName),
  stringNames: result.tuning.map((m, i) => (i === 0 ? NAMES[m % 12].toLowerCase() : NAMES[m % 12])),
  source: { file: path.basename(inPath), kind: result.kind, ...(result.tempo ? { tempo: result.tempo } : {}) },
  bars: result.bars,
  notes: result.notes,
};
fs.writeFileSync(outPath, JSON.stringify(song, null, 1) + "\n");
const tech = {};
for (const n of song.notes) for (const k of ["h", "p", "slide", "bend", "release", "vib", "pm", "tie", "ghost", "x", "harm", "tap"]) if (n[k]) tech[k] = (tech[k] || 0) + 1;
console.log(JSON.stringify({ ok: true, out: outPath, kind: result.kind, notes: song.notes.length, bars: song.bars.length, techniques: tech, tuning: song.tuning, warnings: result.warnings }, null, 2));

// =====================================================================================
// ASCII tab
// =====================================================================================
function fromAscii(text) {
  const warnings = [];
  const lines = text.replace(/\t/g, "    ").split(/\r?\n/);
  const TAB_LINE = /^\s*([A-Ga-g][#b]?)?\s*([|:])(.*)$/;
  const isTabBody = (body) => {
    const t = body.replace(/\s+$/, "");
    if (t.length < 4) return false;
    const dash = (t.match(/[-=]/g) || []).length;
    const ok = (t.match(/[-=|0-9hpbrstTx~\/\\()<>^.*]/g) || []).length;
    return dash >= 3 && ok / t.length > 0.85;
  };
  // find systems: runs of >= 4 consecutive tab lines
  const systems = [];
  for (let i = 0; i < lines.length; ) {
    const run = [];
    let j = i;
    while (j < lines.length) {
      const m = lines[j].match(TAB_LINE);
      if (!m || !isTabBody(m[3])) break;
      run.push({ idx: j, label: m[1] || "", start: lines[j].search(/[|:]/) + 1 });
      j++;
    }
    if (run.length >= 4) {
      systems.push(run);
      i = j;
    } else i++;
  }
  if (!systems.length) throw new Error("no tab systems found (expected blocks of lines like 'e|--5--7--|')");
  const nStr = systems[0].length;
  if (systems.some((s) => s.length !== nStr)) warnings.push("systems have different string counts; using the first system's count");

  // tuning from labels of the first system, else standard
  let tuning = STANDARD.slice(0, nStr);
  if (nStr !== 6) {
    warnings.push(`${nStr}-string tab: using a standard tuning guess; set "tuning" in song.json if it differs`);
    tuning = nStr === 4 ? [43, 38, 33, 28] : nStr === 7 ? [64, 59, 55, 50, 45, 40, 35] : STANDARD.slice(0, nStr);
  }

  const notes = [];
  const bars = [];
  let colBase = 0;
  for (const sys of systems) {
    const bodies = sys.slice(0, nStr).map((r) => lines[r.idx].slice(r.start).replace(/\s+$/, ""));
    const width = Math.max(...bodies.map((b) => b.length));
    // palm-mute / annotation line directly above the system
    const above = lines[sys[0].idx - 1] || "";
    const pmSpans = [];
    {
      const off = sys[0].start;
      const re = /(P\.?\s?M\.?|pm)[-.|]*/gi;
      let m;
      while ((m = re.exec(above))) {
        let end = m.index + m[0].length;
        pmSpans.push([m.index - off, end - off]);
      }
    }
    // bars: '|' present on most strings at a column
    for (let c = 0; c < width; c++) {
      const k = bodies.filter((b) => b[c] === "|").length;
      if (k >= Math.ceil(nStr * 0.7) && c > 0 && c < width - 1) bars.push({ col: colBase + c });
    }
    for (let s = 0; s < nStr; s++) {
      const b = bodies[s];
      let pending = null; // technique that applies to the next note on this string
      let last = null;
      for (let c = 0; c < b.length; c++) {
        const ch = b[c];
        const mkNote = (fret, extra = {}) => {
          const n = { col: colBase + c, s: s + 1, f: fret, ...extra };
          if (pending === "h") n.h = 1;
          if (pending === "p") n.p = 1;
          if (pending === "slide") n.slide = 1;
          if (pending === "tap") n.tap = 1;
          pending = null;
          if (pmSpans.some(([a, z]) => c >= a && c < z)) n.pm = 1;
          notes.push(n);
          last = n;
          return n;
        };
        if (/[0-9]/.test(ch)) {
          let num = ch;
          if (/[0-9]/.test(b[c + 1] || "") && Number(ch + b[c + 1]) <= 30) num += b[c + 1];
          const n = mkNote(Number(num));
          c += num.length - 1;
          // bend: 7b9, 7b9r7, 7b, 7^9, 7b(9)
          if (b[c + 1] === "b" || b[c + 1] === "^") {
            let k = c + 2;
            if (b[k] === "(") k++;
            let tgt = "";
            while (/[0-9]/.test(b[k] || "") && tgt.length < 2) tgt += b[k++];
            if (b[k] === ")") k++;
            n.bend = tgt ? Math.max(0.25, (Number(tgt) - n.f) / 2) : 1;
            c = k - 1;
            if (b[c + 1] === "r") {
              n.release = 1;
              let kk = c + 2;
              while (/[0-9]/.test(b[kk] || "")) kk++;
              c = kk - 1;
            }
          }
          continue;
        }
        if (ch === "(" && /[0-9]/.test(b[c + 1] || "")) {
          let k = c + 1;
          let num = "";
          while (/[0-9]/.test(b[k] || "") && num.length < 2) num += b[k++];
          if (b[k] === ")") {
            const prevNote = last;
            const tieTo = prevNote && prevNote.f === Number(num);
            const n = mkNote(Number(num), tieTo ? { tie: 1 } : { ghost: 1 });
            if (tieTo && prevNote.bend) n.bend = prevNote.bend;
            c = k;
            // "(14)r" or "(14)r12": release of a held bend
            if (b[c + 1] === "r" && n.bend) {
              n.release = 1;
              let kk = c + 2;
              while (/[0-9]/.test(b[kk] || "")) kk++;
              c = kk - 1;
            }
            continue;
          }
        }
        if (ch === "<" && /[0-9]/.test(b[c + 1] || "")) {
          let k = c + 1;
          let num = "";
          while (/[0-9]/.test(b[k] || "") && num.length < 2) num += b[k++];
          if (b[k] === ">") {
            mkNote(Number(num), { harm: "N" });
            c = k;
            continue;
          }
        }
        if (ch === "x" || ch === "X") {
          mkNote(last ? last.f : 0, { x: 1 });
          continue;
        }
        if (ch === "h" || ch === "H") pending = "h";
        else if (ch === "p" || ch === "P") pending = "p";
        else if (ch === "/" || ch === "\\" || ch === "s") pending = "slide";
        else if ((ch === "t" || ch === "T") && /[0-9]/.test(b[c + 1] || "")) pending = "tap";
        else if (ch === "~" && last) {
          let k = c;
          while (b[k] === "~") k++;
          last.vibCols = k - c;
          last.vib = 1;
          c = k - 1;
        }
      }
    }
    colBase += width + 2;
  }
  notes.sort((a, b) => a.col - b.col || a.s - b.s);
  return { kind: "ascii", tuning, notes, bars, warnings };
}

// =====================================================================================
// Guitar Pro / MusicXML / AlphaTex via alphaTab
// =====================================================================================
async function fromScore(file) {
  let alphaTab;
  try {
    alphaTab = await import("@coderline/alphatab");
  } catch {
    throw new Error("alphaTab is not installed: run `npm install` in " + path.dirname(new URL(import.meta.url).pathname));
  }
  const settings = new alphaTab.Settings();
  const bytes = new Uint8Array(fs.readFileSync(file));
  const score = alphaTab.importer.ScoreLoader.loadScoreFromBytes(bytes, settings);
  const warnings = [];

  const guitarish = score.tracks.filter((t) => t.staves.some((s) => s.isStringed || (s.tuning && s.tuning.length >= 4)));
  if (flag("list-tracks")) {
    console.log(JSON.stringify(score.tracks.map((t, i) => ({ index: i, name: t.name, strings: t.staves[0]?.tuning?.length || 0 })), null, 2));
    process.exit(0);
  }
  let track;
  const tIdx = opt("track");
  if (tIdx != null) track = score.tracks[Number(tIdx)];
  else {
    // prefer a track named lead/solo, else the first stringed track
    track = guitarish.find((t) => /lead|solo/i.test(t.name)) || guitarish[0] || score.tracks[0];
    if (guitarish.length > 1) warnings.push(`several guitar tracks; picked "${track.name}". Use --list-tracks and --track N to choose.`);
  }
  const staff = track.staves.find((s) => s.tuning && s.tuning.length) || track.staves[0];
  const tuning = staff.tuning.slice(); // high -> low
  const nStr = tuning.length;

  // tempo map: tick -> seconds
  const QT = 960;
  const tempoPts = []; // [tick, bpm]
  for (const mb of score.masterBars) {
    const len = mb.calculateDuration ? mb.calculateDuration() : (QT * 4 * mb.timeSignatureNumerator) / mb.timeSignatureDenominator;
    for (const a of mb.tempoAutomations || []) tempoPts.push([mb.start + (a.ratioPosition || 0) * len, a.value]);
  }
  if (!tempoPts.length || tempoPts[0][0] > 0) tempoPts.unshift([0, score.tempo || 120]);
  tempoPts.sort((a, b) => a[0] - b[0]);
  const tickToSec = (tick) => {
    let sec = 0;
    for (let i = 0; i < tempoPts.length; i++) {
      const [t0, bpm] = tempoPts[i];
      const t1 = i + 1 < tempoPts.length ? tempoPts[i + 1][0] : Infinity;
      if (tick <= t0) break;
      const seg = Math.min(tick, t1) - t0;
      sec += (seg / QT) * (60 / bpm);
    }
    return sec;
  };

  const fromBar = Number(opt("from-bar", 1)) - 1;
  const toBar = Number(opt("to-bar", score.masterBars.length)) - 1;
  const notes = [];
  const bars = [];
  const lastOn = {};
  for (let bi = fromBar; bi <= toBar && bi < staff.bars.length; bi++) {
    const mb = score.masterBars[bi];
    bars.push({ beat: r3(mb.start / QT), ts: r3(tickToSec(mb.start)) });
    const bar = staff.bars[bi];
    for (const voice of bar.voices.slice(0, 1)) {
      for (const beat of voice.beats) {
        if (beat.isRest || !beat.notes.length) continue;
        const tick = beat.absolutePlaybackStart;
        for (const n of beat.notes) {
          const s = nStr + 1 - n.string; // alphaTab: 1 = lowest string
          const out = { beat: r3(tick / QT), ts: r3(tickToSec(tick)), s, f: n.fret };
          const durSec = tickToSec(tick + beat.playbackDuration) - tickToSec(tick);
          if (n.isTieDestination) out.tie = 1;
          if (n.isDead) out.x = 1;
          if (n.isGhost && !n.isTieDestination) out.ghost = 1;
          if (n.isPalmMute) out.pm = 1;
          if (n.harmonicType && n.harmonicType !== 0) out.harm = n.harmonicType === 1 ? "N" : "A";
          if (beat.tap || n.isLeftHandTapped) out.tap = 1;
          if ((n.vibrato && n.vibrato !== 0) || (beat.vibrato && beat.vibrato !== 0)) out.vib = r3(durSec);
          if (n.hammerPullOrigin) {
            if (n.fret > n.hammerPullOrigin.fret) out.h = 1;
            else out.p = 1;
          }
          const prev = lastOn[s];
          if (prev && prev.slideOut) out.slide = 1;
          if (n.hasBend || (n.bendPoints && n.bendPoints.length)) {
            const pts = n.bendPoints || [];
            const maxV = Math.max(0, ...pts.map((p) => p.value));
            const firstV = pts.length ? pts[0].value : 0;
            const lastV = pts.length ? pts[pts.length - 1].value : 0;
            if (maxV > 0) {
              out.bend = Math.round((maxV / 4) * 4) / 4; // quarter tones -> steps, in 1/4 steps
              if (firstV > 0) out.pre = 1;
              if (lastV < maxV) out.release = 1;
              const peak = pts.findIndex((p) => p.value === maxV);
              const relIdx = pts.findIndex((p, i) => i > peak && p.value < maxV);
              if (out.release && relIdx > 0) out.hold = r3((pts[relIdx].offset / 60) * durSec);
              else if (!out.release) out.hold = r3(durSec * 0.9);
            }
          }
          notes.push(out);
          lastOn[s] = { slideOut: n.slideOutType === 1 || n.slideOutType === 2 };
        }
      }
    }
  }
  if (!notes.length) warnings.push("no notes found in the chosen track/bars");
  const tempo = tempoPts.map(([tick, bpm]) => ({ beat: r3(tick / QT), bpm }));
  return { kind: "score", title: score.title, artist: score.artist, tuning, notes, bars, tempo, warnings };
}

function r3(n) {
  return Math.round(n * 1000) / 1000;
}
