#!/usr/bin/env node
// Build a HyperFrames project for a guitar-tab tutorial video from a timed song.json.
//
//   node build.mjs <song.json> --out <projectDir> [--audio-format keep]
//
// The project gets: index.html (root, audio, scene hosts), compositions/{backdrop,neck,tab,header}.html,
// assets/{song.*, logo.*, neck.svg}. Note timing lives in song.json: edit it and rebuild rather than
// hand-editing the generated scene files.
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_STYLE, makeGeometry } from "./lib/geometry.mjs";
import { neckSvg, NECK_SVG_BOX } from "./lib/neck-svg.mjs";
import { loadConfig } from "./lib/config.mjs";

// ---------------------------------------------------------------- args
const argv = process.argv.slice(2);
if (!argv.length || argv.includes("-h") || argv.includes("--help")) {
  console.log("usage: node build.mjs <song.json> --out <projectDir>");
  process.exit(argv.length ? 0 : 1);
}
const songPath = path.resolve(argv[0]);
const outIdx = argv.indexOf("--out");
if (outIdx < 0) throw new Error("--out <projectDir> is required");
const outDir = path.resolve(argv[outIdx + 1]);
const songDir = path.dirname(songPath);
const song = JSON.parse(fs.readFileSync(songPath, "utf8"));

// style: built-in defaults < your config.json "style" < this song's "style"
const S = { ...DEFAULT_STYLE, ...loadConfig().style, ...(song.style || {}) };
const G = makeGeometry(S);
const r3 = (n) => Math.round(n * 1000) / 1000;
const r1 = (n) => Math.round(n * 10) / 10;
const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// ---------------------------------------------------------------- notes & timing
const raw = (song.notes || []).filter((n) => Number.isFinite(n.t) && n.s >= 1 && n.s <= 6);
if (!raw.length) throw new Error("song.json has no timed notes (each note needs t, s, f)");
raw.sort((a, b) => a.t - b.t || a.s - b.s);
const firstT = raw[0].t;
const lastT = raw[raw.length - 1].t;
// with a count-in the video opens 3.5 s before the first note; without one it starts right away
const lead = song.lead ?? (song.countIn ? 3.5 : 0.3);
const clipStart = r3(song.clip?.start ?? Math.max(0, firstT - lead));
const lastHold = Math.max(raw[raw.length - 1].hold || 0, raw[raw.length - 1].d || 0, 1.2);
import { execFileSync } from "node:child_process";
let audioDur = Infinity;
try {
  const out = execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path.resolve(songDir, song.audio)]).toString().trim();
  if (Number.isFinite(parseFloat(out))) audioDur = parseFloat(out);
} catch {}
// the video runs on `tail` s after the last note so the music can fade out under the ring-out
const clipEnd = r3(Math.min(song.clip?.end ?? lastT + lastHold + Math.max(1.5, S.tail ?? 2.5), audioDur - 0.02));
const D = r3(clipEnd - clipStart);
// the music always fades out at the end (and fades in very briefly, since the clip usually starts mid-song)
const fadeOut = r3(Math.min(Math.max(0.5, S.audioFadeOut ?? 2), D * 0.4));
const fadeIn = r3(Math.min(Math.max(0, S.audioFadeIn ?? 0.08), D * 0.1));

const notes = raw
  .map((n) => ({ ...n, vt: r3(n.t - clipStart) }))
  .filter((n) => n.vt >= -0.001 && n.vt < D - 0.05);
notes.forEach((n, i) => (n.id = i));

// onset groups (chords share one group)
const groups = [];
for (const n of notes) {
  const g = groups[groups.length - 1];
  if (g && Math.abs(n.vt - g.vt) < 0.012) g.notes.push(n);
  else groups.push({ vt: n.vt, notes: [n] });
}
groups.forEach((g, gi) => {
  g.end = gi + 1 < groups.length ? groups[gi + 1].vt : D;
  for (const n of g.notes) {
    n.gi = gi;
    n.te = g.end;
  }
});
// previous note on the same string (for legato / slide / tie)
const lastOnString = {};
for (const n of notes) {
  n.prev = lastOnString[n.s] ?? null;
  lastOnString[n.s] = n;
}

const PH = S.playheadX;
const PPS = S.pxPerSecond;
const X = (vt) => PH + PPS * vt;
const panelH = S.panelBottom - S.panelTop;
const sy = (s) => S.firstStringY - S.panelTop + (s - 1) * S.stringGap; // panel-local
const laneY = 46; // annotation lane, panel-local
const stripW = Math.ceil(X(D) + 600);

function noteText(n) {
  let t = n.x ? "x" : String(n.f);
  if (n.harm) t = `&lt;${t}&gt;`;
  if (n.tie || n.ghost) t = `(${t})`;
  return t;
}
const chipHalf = (n) => 6 + noteText(n).replace(/&[lg]t;/g, "<").length * 9.5;

function bendWord(b) {
  if (b === 0.25) return "¼";
  if (b === 0.5) return "½";
  if (b === 1) return "full";
  if (b === 1.5) return "1½";
  if (b === 2) return "2";
  return String(b);
}
function techLabel(n) {
  if (typeof n.label === "string") return n.label || null; // "" hides the pill
  if (n.bend) {
    if (n.tie && n.release) return "release";
    if (n.pre && n.release) return "pre-bend & release";
    if (n.pre) return "pre-bend";
    if (n.release) return "bend & release";
    return n.bend === 1 ? "full bend" : n.bend === 0.5 ? "half bend" : `${bendWord(n.bend)} bend`;
  }
  if (n.slide) return "slide";
  if (n.h) return "hammer-on";
  if (n.p) return "pull-off";
  if (n.tap) return "tap";
  if (n.harm) return "harmonic";
  if (n.vib) return "vibrato";
  if (n.x) return "dead note";
  if (n.trem) return "tremolo";
  return null;
}

// ---------------------------------------------------------------- tab strip annotations (SVG)
const svg = [];
const lineColor = "rgba(236,222,200,0.92)";
// bars
for (const b of song.bars || []) {
  const vt = b - clipStart;
  if (vt < 0 || vt > D) continue;
  svg.push(`<line x1="${r1(X(vt))}" y1="${sy(1)}" x2="${r1(X(vt))}" y2="${sy(6)}" stroke="rgba(214,184,140,0.38)" stroke-width="2"/>`);
}
// palm-mute groups
let pmRun = [];
const flushPM = () => {
  if (!pmRun.length) return;
  const x0 = X(pmRun[0].vt) - 18;
  const x1 = X(pmRun[pmRun.length - 1].vt) + 24;
  svg.push(`<text x="${r1(x0)}" y="${laneY + 8}" class="ann-t dim">P.M.</text>`);
  if (x1 > x0 + 70) svg.push(`<line x1="${r1(x0 + 66)}" y1="${laneY + 2}" x2="${r1(x1)}" y2="${laneY + 2}" stroke="rgba(236,222,200,0.6)" stroke-width="2" stroke-dasharray="9 7"/>`);
  pmRun = [];
};
for (const n of notes) {
  if (n.pm) pmRun.push(n);
  else flushPM();
}
flushPM();

for (const n of notes) {
  const x = X(n.vt);
  const y = sy(n.s);
  const ch = chipHalf(n);
  // hammer-on / pull-off arcs
  if ((n.h || n.p) && n.prev) {
    const xp = X(n.prev.vt);
    const a = xp + 4;
    const b = x - 4;
    const m = (a + b) / 2;
    const top = y - 30;
    svg.push(`<path d="M ${r1(a)} ${top + 8} Q ${r1(m)} ${top - 14} ${r1(b)} ${top + 8}" fill="none" stroke="${lineColor}" stroke-width="2.4"/>`);
    svg.push(`<text x="${r1(m)}" y="${top - 10}" class="ann-t" text-anchor="middle">${n.h ? "H" : "P"}</text>`);
  }
  // slides
  if (n.slide && n.prev) {
    const xp = X(n.prev.vt) + chipHalf(n.prev) - 2;
    const xb = x - ch + 2;
    const up = n.f > n.prev.f;
    const ya = up ? y + 7 : y - 7;
    const yb = up ? y - 7 : y + 7;
    if (xb > xp + 6) svg.push(`<line x1="${r1(xp)}" y1="${ya}" x2="${r1(xb)}" y2="${yb}" stroke="${lineColor}" stroke-width="2.4"/>`);
  }
  // bends
  if (n.bend) {
    const word = bendWord(n.bend);
    if (n.tie || n.pre) {
      // release of a held (or pre-) bend: curved arrow dropping into the note
      if (n.release) {
        const xa = x - ch - 34;
        const yTop = Math.min(laneY - 6, y - 44);
        svg.push(`<path d="M ${r1(xa)} ${yTop} Q ${r1(xa + 28)} ${yTop} ${r1(xa + 30)} ${y - 24}" fill="none" stroke="${lineColor}" stroke-width="2.4"/>`);
        svg.push(`<path d="M ${r1(xa + 23)} ${y - 28} L ${r1(xa + 30)} ${y - 14} L ${r1(xa + 37)} ${y - 28} Z" fill="${lineColor}"/>`);
      }
      if (n.pre && !n.tie) {
        svg.push(`<path d="M ${r1(x - 4)} ${y - 22} L ${r1(x - 4)} ${laneY + 10}" stroke="${lineColor}" stroke-width="2.4"/>`);
        svg.push(`<path d="M ${r1(x - 11)} ${laneY + 14} L ${r1(x - 4)} ${laneY} L ${r1(x + 3)} ${laneY + 14} Z" fill="${lineColor}"/>`);
        svg.push(`<text x="${r1(x + 6)}" y="${laneY + 8}" class="ann-t">${word}</text>`);
      }
      if (n.tie && !n.release && n.hold) {
        svg.push(`<line x1="${r1(x + ch)}" y1="${laneY + 2}" x2="${r1(x + PPS * n.hold)}" y2="${laneY + 2}" stroke="${lineColor}" stroke-width="2" stroke-dasharray="9 7"/>`);
      }
    } else {
      const bx = x + ch - 2;
      svg.push(`<path d="M ${r1(bx)} ${y - 8} C ${r1(bx + 12)} ${y - 14}, ${r1(bx + 14)} ${y - 24}, ${r1(bx + 14)} ${laneY + 12}" fill="none" stroke="${lineColor}" stroke-width="2.4"/>`);
      svg.push(`<path d="M ${r1(bx + 7)} ${laneY + 15} L ${r1(bx + 14)} ${laneY} L ${r1(bx + 21)} ${laneY + 15} Z" fill="${lineColor}"/>`);
      svg.push(`<text x="${r1(bx + 24)}" y="${laneY + 8}" class="ann-t">${word}</text>`);
      const textEnd = bx + 24 + word.length * 14 + 6;
      const holdEnd = x + PPS * (n.hold ?? (n.release ? Math.min(0.25, n.te - n.vt) : 0));
      if (holdEnd > textEnd + 12) {
        svg.push(`<line x1="${r1(textEnd)}" y1="${laneY + 2}" x2="${r1(holdEnd)}" y2="${laneY + 2}" stroke="${lineColor}" stroke-width="2" stroke-dasharray="9 7"/>`);
      }
      if (n.release) {
        const rx = Math.max(holdEnd, textEnd);
        svg.push(`<path d="M ${r1(rx - 6)} ${laneY + 2} Q ${r1(rx + 18)} ${laneY + 2} ${r1(rx + 22)} ${laneY + 30}" fill="none" stroke="${lineColor}" stroke-width="2.4"/>`);
        svg.push(`<path d="M ${r1(rx + 14)} ${y - 26} L ${r1(rx + 22)} ${y - 12} L ${r1(rx + 30)} ${y - 26} Z" fill="${lineColor}"/>`);
      }
    }
  }
  // vibrato wave
  if (n.vib) {
    const dur = n.vib === true || n.vib === 1 ? Math.max(0.3, n.te - n.vt) : n.vib;
    const xa = x - 4;
    const xb = x + PPS * dur;
    const per = 24;
    let d = `M ${r1(xa)} ${laneY - 4}`;
    for (let px = xa; px < xb - 1; px += per) d += ` q ${per / 4} -7 ${per / 2} 0 t ${per / 2} 0`;
    svg.push(`<path d="${d}" fill="none" stroke="rgba(226,212,192,0.8)" stroke-width="2.4"/>`);
  }
  if (n.tap) svg.push(`<text x="${r1(x)}" y="${laneY + 8}" class="ann-t" text-anchor="middle">T</text>`);
}

// ---------------------------------------------------------------- tab scene
const chipsHtml = notes
  .map(
    (n) =>
      `<div class="n" id="tn${n.id}" style="left:${r1(X(n.vt))}px;top:${r1(sy(n.s))}px"><span class="nb" id="tb${n.id}">${noteText(n)}</span></div>`,
  )
  .join("\n        ");
const stringLabels = (song.stringNames || ["e", "B", "G", "D", "A", "E"])
  .map((name, i) => `<div class="sl" data-layout-ignore style="top:${sy(i + 1)}px">${esc(name)}</div>`)
  .join("");
const staffLines = [1, 2, 3, 4, 5, 6].map((s) => `<div class="ln" style="top:${sy(s) - 1}px"></div>`).join("");

const firstVt = groups[0].vt;
const countIn = !song.countIn ? null : { text: song.countIn?.text ?? "Starts in", max: song.countIn?.max ?? S.countInMax };
let countHtml = "";
let countData = null;
if (countIn && firstVt >= 0.9) {
  const cs = r3(Math.max(0, firstVt - countIn.max));
  const digits = [];
  for (let k = Math.min(countIn.max, Math.ceil(firstVt - cs - 0.001)); k >= 1; k--) {
    const a = Math.max(cs, firstVt - k);
    const b = firstVt - k + 1;
    if (Math.min(b, firstVt) - a >= 0.5) digits.push({ k, a: r3(a), b: r3(Math.min(b, firstVt)) });
  }
  countData = { cs, ce: r3(firstVt), digits };
  countHtml = `<div id="tab-count" class="clip" data-start="${cs}" data-duration="${r3(firstVt - cs)}" data-track-index="1" data-layout-allow-overlap>
        <div id="tab-count-in" class="pill"><span id="tab-count-text" data-var-text="countText">${esc(countIn.text)}</span> <span class="dg">${digits
          .map((d) => `<span class="d" id="cd${d.k}">${d.k}</span>`)
          .join("")}</span></div>
      </div>`;
}

const tabData = { D, stripTo: -r1(PPS * D), chips: groups.map((g) => [g.notes.map((n) => n.id), r3(g.vt), r3(g.end)]), count: countData };

const tabHtml = `<template>
  <style>
    #root { position: absolute; inset: 0; font-family: Inter, sans-serif; }
    #tab-panel { position: absolute; left: 0; top: ${S.panelTop}px; width: ${S.width}px; height: ${panelH}px; overflow: hidden;
      background: linear-gradient(180deg, ${S.bgPanel} 0%, ${S.bg} 100%); }
    #tab-panel::before, #tab-panel::after { content: ""; position: absolute; left: 0; right: 0; height: 2px; background: rgba(236,178,76,0.22); z-index: 6; }
    #tab-panel::before { top: 0; } #tab-panel::after { bottom: 0; }
    .ln { position: absolute; left: 70px; right: 0; height: 2px; background: ${S.staffLine}; }
    .sl { position: absolute; left: 34px; width: 30px; margin-top: -15px; height: 30px; line-height: 30px; text-align: center;
      font-size: 26px; font-weight: 400; color: rgba(214,196,176,0.8); z-index: 1; }
    #tab-fadeL { position: absolute; left: 0; top: 0; bottom: 0; width: 48px; z-index: 4;
      background: linear-gradient(90deg, ${S.bgPanel} 0%, rgba(40,41,70,0) 100%); }
    #tab-strip { position: absolute; left: 0; top: 0; width: ${stripW}px; height: ${panelH}px; z-index: 2; }
    #tab-strip svg { position: absolute; left: 0; top: 0; overflow: visible; }
    .ann-t { font-family: Inter, sans-serif; font-size: 24px; font-weight: 700; fill: rgba(240,228,210,0.95); }
    .ann-t.dim { fill: rgba(226,212,192,0.7); font-weight: 700; }
    .n { position: absolute; width: 120px; height: 48px; margin-left: -60px; margin-top: -24px; display: flex; align-items: center; justify-content: center; }
    .nb { display: inline-block; padding: 1px 6px; border-radius: 6px; background: ${S.chipBg}; color: #f4efe8;
      font-size: ${S.chipSize}px; font-weight: 700; line-height: 40px; letter-spacing: -0.01em; white-space: nowrap; }
    #tab-ph { position: absolute; left: ${PH - 2.5}px; top: 10px; width: 5px; height: ${panelH - 20}px; background: ${S.goldLight}; z-index: 7;
      box-shadow: 0 0 14px rgba(251,211,138,0.55); border-radius: 2px; }
    #tab-ph::before, #tab-ph::after { content: ""; position: absolute; left: -2.5px; width: 10px; height: 8px; background: ${S.goldLight}; border-radius: 1px; }
    #tab-ph::before { top: 0; } #tab-ph::after { bottom: 0; }
    #tab-count { position: absolute; left: ${S.countX - 210}px; top: ${S.panelTop + sy(3) - 40}px; width: 420px; height: 80px; z-index: 9;
      display: flex; align-items: center; justify-content: center; }
    .pill { display: inline-flex; align-items: center; gap: 12px; padding: 12px 26px; border-radius: 22px; border: 3px solid ${S.gold};
      background: rgba(24,18,16,0.92); color: #fde3a7; font-size: 44px; font-weight: 700; white-space: nowrap; }
    .dg { position: relative; display: inline-block; width: 26px; height: 48px; }
    .d { position: absolute; left: 0; top: 0; width: 26px; line-height: 48px; text-align: center; opacity: 0; }
  </style>
  <div id="root" data-composition-id="tab" data-width="${S.width}" data-height="${S.height}"
       data-composition-variables='[{"id":"countText","type":"string","label":"Count-in text","default":${JSON.stringify(countIn?.text ?? "Starts in")}}]'>
    <div id="tab-panel" data-layout-allow-overflow data-layout-allow-overlap data-layout-allow-occlusion>
      ${staffLines}
      <div id="tab-strip">
        <svg width="${stripW}" height="${panelH}" viewBox="0 0 ${stripW} ${panelH}">${svg.join("")}</svg>
        ${chipsHtml}
      </div>
      <div id="tab-fadeL"></div>
      ${stringLabels}
      <div id="tab-ph"></div>
    </div>
    ${countHtml}
  </div>
  <script type="application/json" id="tab-data">${JSON.stringify(tabData)}</script>
  <script>
    (function () {
      const data = JSON.parse(document.getElementById("tab-data").textContent);
      const tl = gsap.timeline({ paused: true });
      const IR = { immediateRender: false };
      const OFF = { color: "#f4efe8", textShadow: "0 0 0px rgba(255,200,97,0)" };
      const ON = { color: "${S.goldHot}", textShadow: "0 0 16px rgba(255,200,97,0.95)" };
      tl.fromTo("#tab-strip", { x: 0 }, { x: data.stripTo, duration: data.D, ease: "none" }, 0);
      for (const [ids, t0, t1] of data.chips) {
        for (const id of ids) {
          const el = "#tb" + id;
          tl.fromTo(el, OFF, { ...ON, duration: 0.06, ease: "power2.out", ...IR }, t0);
          if (t1 < data.D - 0.02) tl.fromTo(el, ON, { ...OFF, duration: 0.2, ease: "power1.out", ...IR }, t1);
        }
      }
      if (data.count) {
        const c = data.count;
        for (const d of c.digits) {
          tl.fromTo("#cd" + d.k, { opacity: 0, y: 10 }, { opacity: 1, y: 0, duration: 0.14, ease: "power2.out", ...IR }, d.a);
          if (d.b < c.ce - 0.01) tl.fromTo("#cd" + d.k, { opacity: 1, y: 0 }, { opacity: 0, y: -10, duration: 0.12, ease: "power2.in", ...IR }, d.b - 0.12);
        }
        tl.fromTo("#tab-count-in", { opacity: 0, scale: 0.92 }, { opacity: 1, scale: 1, duration: 0.25, ease: "back.out(2)", ...IR }, c.cs);
        tl.fromTo("#tab-count-in", { opacity: 1 }, { opacity: 0, duration: 0.25, ease: "power1.in", ...IR }, Math.max(c.cs + 0.3, c.ce - 0.26));
      }
      tl.set({}, {}, data.D);
      window.__timelines["tab"] = tl;
    })();
  </script>
</template>
`;

// ---------------------------------------------------------------- neck scene
const X0 = G.noteX(S.restFocusFret);
const axis = G.axis;
const camAt = (F) => ({ x: r1(-(F - X0) * axis.x), y: r1(-(F - X0) * axis.y) });
// open strings are drawn at the nut: when a song uses them the camera may pan down far enough to show it
const usesOpen = notes.some((n) => n.f === 0);
const camMin = usesOpen ? Math.min(S.cameraMinFret, S.cameraMinFretOpen) : S.cameraMinFret;
const clampF = (F) => Math.min(G.noteX(S.cameraMaxFret), Math.max(G.noteX(camMin), F));
const gx = (g) => (g.notes.length ? g.notes.reduce((a, n) => a + G.noteX(n.f), 0) / g.notes.length : null);
// camera keyframes
const cam = [];
{
  const xs0 = groups.slice(0, 6).map(gx).filter((v) => v != null);
  let F = clampF(xs0.length ? xs0.reduce((a, b) => a + b, 0) / xs0.length : X0);
  var camStart = camAt(F);
  let busyUntil = 0;
  groups.forEach((g, gi) => {
    const x = gx(g);
    if (x == null) return;
    if (Math.abs(x - F) <= S.cameraDeadzone) return;
    const ahead = groups.slice(gi, gi + 6).map(gx).filter((v) => v != null);
    const target = clampF(ahead.reduce((a, b) => a + b, 0) / ahead.length);
    if (Math.abs(target - F) < 40) return;
    const t = Math.max(busyUntil, g.vt - 0.35, 0);
    const d = 0.75;
    cam.push({ t: r3(t), d, ...(() => { const a = camAt(F); const b = camAt(target); return { x0: a.x, y0: a.y, x1: b.x, y1: b.y }; })() });
    busyUntil = t + d;
    F = target;
  });
}

// fret label highlight intervals
const fretOn = {};
for (const n of notes) {
  if (n.f <= 0 || n.f > S.frets) continue;
  const list = (fretOn[n.f] ||= []);
  const t0 = n.vt;
  const t1 = n.te;
  const last = list[list.length - 1];
  if (last && t0 - last[1] < 0.3) last[1] = Math.max(last[1], t1);
  else list.push([t0, t1]);
}
const fretData = Object.entries(fretOn).map(([f, iv]) => [Number(f), iv.map(([a, b]) => [r3(a), r3(b)])]);

// markers
const K = S.lookahead;
const labels = [];
const markers = notes.map((n) => {
  const x = G.noteX(n.f);
  const y = G.stringY(n.s, x);
  const g = groups[n.gi];
  const gap = n.te - n.vt;
  let vs = n.vt;
  let slideDx = 0;
  if (n.slide && n.prev && n.prev.f !== n.f) {
    const sd = Math.min(0.2, Math.max(0.06, (n.vt - n.prev.vt) * 0.6));
    vs = Math.max(0, n.vt - sd);
    slideDx = r1(G.noteX(n.prev.f) - x);
  }
  const gin = Math.max(0, n.vt - 1.6, n.gi - K >= 0 ? groups[n.gi - K].vt : 0);
  const m = {
    id: n.id,
    vt: n.vt,
    vs: r3(vs),
    ve: r3(n.te),
    gin: !n.tie && gin < vs - 0.1 ? r3(gin) : null,
    tie: n.tie ? 1 : 0,
    ring: !n.tie && !n.h && !n.p ? 1 : 0,
    sdx: slideDx,
  };
  if (n.bend) {
    const low = S.bendToward !== "high";
    const dir = (n.s <= 4 ? 1 : -1) * (low ? 1 : -1);
    // how far the string is pushed (neck px): a full bend ≈ 0.9 of a string gap, a half bend ≈ 0.55
    const px = r1(dir * Math.max(18, G.stringGapAt(x) * 0.9 * Math.pow(Math.min(n.bend, 1.5), 0.7)));
    const relAt = n.release ? (n.tie ? n.vt + Math.min(0.12, gap * 0.3) : n.vt + (n.hold ?? Math.min(0.3, gap * 0.5))) : null;
    m.bend = { px, pre: n.pre || n.tie ? 1 : 0, rel: relAt != null ? r3(Math.min(relAt, n.te - 0.08)) : null, s: n.s, x: r1(x), y: r1(y) };
  }
  if (n.vib && !n.bend) {
    const dur = n.vib === true || n.vib === 1 ? gap : Math.min(n.vib, gap);
    if (dur > 0.18) m.vib = { t0: r3(n.vt + 0.06), n: Math.max(1, Math.floor((dur - 0.06) / 0.09)) };
  }
  const lab = techLabel(n);
  // palm-mute label only on the first note of a run
  const pmLab = n.pm && !(n.prev && n.prev.pm) && !notes[n.id - 1]?.pm ? "palm mute" : null;
  const text = n.label === "" ? null : lab || pmLab;
  if (text) {
    m.lab = 1;
    // shown while the note sounds, but at most ~1.6 s (a long last note would otherwise keep its pill to the end)
    labels.push({ id: n.id, t0: vs, t1: Math.min(Math.max(n.te, vs + 0.55), vs + Math.max(0.55, S.labelMax ?? 1.6)) });
  }
  return { n, x, y, text, m };
});
// labels never overlap: each ends when the next begins
labels.sort((a, b) => a.t0 - b.t0);
labels.forEach((l, i) => {
  const next = labels[i + 1];
  if (next && l.t1 > next.t0) l.t1 = next.t0;
  l.t1 = Math.min(l.t1, D);
  const mk = markers[l.id].m;
  mk.lab = [r3(l.t0), r3(l.t1)];
});

// ---------------------------------------------------------------- the comet
// A glowing ball flies from the previous note to the next one and lands as it lights; repeated notes in
// one spot get an in-place hop. Positions are the markers' neck-local coordinates, so the camera carries it.
const flights = [];
if (S.comet !== false) {
  const posOf = (n) => ({ x: markers[n.id].x, y: markers[n.id].y });
  let prevRep = null;
  let prevVt = null;
  for (const g of groups) {
    const picked = g.notes.filter((n) => !n.tie);
    if (!picked.length) continue;
    let rep = picked[0];
    if (prevRep) {
      const a = posOf(prevRep);
      rep = picked.reduce((best, n) => {
        const p = posOf(n), q = posOf(best);
        return Math.hypot(p.x - a.x, p.y - a.y) < Math.hypot(q.x - a.x, q.y - a.y) ? n : best;
      }, picked[0]);
      const b = posOf(rep);
      const gap = g.vt - prevVt;
      const want = Math.min(S.cometMaxFlight, Math.max(0.08, gap * 0.55));
      const t0 = Math.max(prevVt + 0.03, g.vt - want);
      const dur = g.vt - t0;
      if (dur >= 0.05) {
        const dist = Math.hypot(b.x - a.x, b.y - a.y);
        const hop = dist < 6 ? 30 : Math.min(80, Math.max(18, dist * 0.22));
        flights.push({ t0: r3(t0), t1: r3(g.vt), ax: r1(a.x), ay: r1(a.y), bx: r1(b.x), by: r1(b.y), h: r1(hop) });
      }
    }
    prevRep = rep;
    prevVt = g.vt;
  }
  // the comet shows only while it is moving: fade in after a rest, fade out before one
  flights.forEach((f, i) => {
    const prev = flights[i - 1];
    const next = flights[i + 1];
    f.fin = !prev || f.t0 - prev.t1 > 0.14 ? 1 : 0;
    f.fout = !next || next.t0 - f.t1 > 0.14 ? 1 : 0;
  });
}
const cometHtml = flights.length
  ? `<div id="cm" class="cm">${[0, 1, 2, 3]
      .concat([4, 5])
      .map((k) => `<div class="cmo" id="cmo${k}"><div class="cmi" id="cmi${k}"><div class="cmd cmd${k}"></div></div></div>`)
      .reverse()
      .join("")}</div>`
  : "";
const hopX = r3(-Math.sin((S.neckAngle * Math.PI) / 180));
const hopY = r3(-Math.cos((S.neckAngle * Math.PI) / 180));

const fretLabelsHtml = Array.from({ length: S.frets }, (_, i) => i + 1)
  .map((f) => {
    const x = G.fretMid(f);
    const y = -(G.halfWidth(x) + S.fretLabelGap);
    return `<div class="fl" style="left:${r1(x)}px;top:${r1(y)}px"><span id="fl${f}">${f}</span></div>`;
  })
  .join("\n          ");

const markersHtml = markers
  .map(
    ({ n, x, y, text, m }) => `<div class="mk" style="left:${r1(x)}px;top:${r1(y)}px">${
      m.bend ? `<div class="bt" id="bt${n.id}"></div><div class="ba ${m.bend.px > 0 ? "dn" : "up"}" id="ba${n.id}" style="top:${m.bend.px > 0 ? 31 : -44}px"></div>` : ""
    }<div class="mv" id="mv${n.id}"><div class="rt"><div class="gh" id="gh${n.id}">${n.x ? "x" : n.f}</div><div class="rg" id="rg${n.id}"></div><div class="dc" id="dc${n.id}">${n.x ? "x" : n.f}</div>${
              text ? `<div class="lb" id="lb${n.id}">${esc(text)}</div>` : ""
            }</div></div></div>`,
  )
  .join("\n          ");

// Bent strings: for every bend, a copy of that string from the nut end to the bridge end through the
// fretted point. The timeline pushes the fretted point sideways (the bend) and back (the release).
const STRING_GAUGE = [2.2, 2.8, 3.6, 4.4, 5.2, 6.0];
const SX0 = -420;
const SX1 = 3400;
const bentStringsHtml = markers
  .filter((k) => k.m.bend)
  .map((k) => {
    const b = k.m.bend;
    const w = STRING_GAUGE[b.s - 1] || 3;
    const ya = r1(G.stringY(b.s, SX0));
    const yb = r1(G.stringY(b.s, SX1));
    const seg = (cls, sw, extra = "") =>
      `<line class="${cls}" x1="${SX0}" y1="${ya}" x2="${b.x}" y2="${b.y}" stroke-width="${sw}"${extra}/><line class="${cls}" x1="${b.x}" y1="${b.y}" x2="${SX1}" y2="${yb}" stroke-width="${sw}"${extra}/>`;
    return `<g id="bs${k.m.id}" class="bs" opacity="0">${seg("bsc", w + 14)}${seg("bsg", w + 7)}${seg("bss", w)}${seg("bsh", Math.max(0.9, w * 0.32))}</g>`;
  })
  .join("");

const neckData = { D, cam0: camStart, cam, frets: fretData, m: markers.map((k) => k.m), fl: flights, hop: [hopX, hopY] };
const B = NECK_SVG_BOX;
const neckHtml = `<template>
  <style>
    #root { position: absolute; inset: 0; overflow: hidden; font-family: Inter, sans-serif; }
    #nk-cam { position: absolute; left: 0; top: 0; width: 0; height: 0; }
    #nk-rig { position: absolute; left: ${S.anchorX}px; top: ${S.anchorY}px; width: 0; height: 0; transform: rotate(${S.neckAngle}deg); transform-origin: 0 0; }
    #nk-local { position: absolute; left: ${r1(-X0)}px; top: 0; width: 0; height: 0; }
    #nk-art { position: absolute; left: ${B.x}px; top: ${B.y}px; width: ${B.w}px; height: ${B.h}px; }
    .fl { position: absolute; width: 60px; height: 40px; margin-left: -30px; margin-top: -20px; transform: rotate(${-S.neckAngle}deg);
      display: flex; align-items: center; justify-content: center; }
    .fl span { display: inline-block; font-size: 30px; font-weight: 700; color: ${song.silhouette ? S.fretLabelOnImage : S.fretLabel};${song.silhouette ? " text-shadow: 0 0 8px rgba(13,12,29,0.95);" : ""} }
    .mk { position: absolute; width: 0; height: 0; }
    .mv { position: absolute; left: 0; top: 0; width: 0; height: 0; }
    .rt { position: absolute; left: 0; top: 0; width: 0; height: 0; transform: rotate(${-S.neckAngle}deg); }
    .gh, .dc, .rg { position: absolute; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-weight: 700; opacity: 0; }
    .gh { left: -21px; top: -21px; width: 42px; height: 42px; background: rgba(14,10,20,0.6); border: 2px solid rgba(255,246,232,0.8);
      color: rgba(255,250,240,0.94); font-size: 22px; box-sizing: border-box; }
    .dc { left: -29px; top: -29px; width: 58px; height: 58px; color: #2a1606; font-size: 28px; box-sizing: border-box;
      background: linear-gradient(155deg, #ffe7a6 0%, #fcc95e 42%, #e7952d 100%); border: 2px solid rgba(255,244,214,0.75);
      box-shadow: 0 0 22px rgba(255,186,72,0.75), 0 8px 14px rgba(0,0,0,0.55); }
    .rg { left: -30px; top: -30px; width: 60px; height: 60px; border: 3px solid ${S.goldHot}; box-sizing: border-box; box-shadow: 0 0 12px rgba(255,190,80,0.5); }
    .bt { position: absolute; left: -24px; top: -24px; width: 48px; height: 48px; border-radius: 50%; border: 3px solid ${S.goldHot}; box-sizing: border-box;
      opacity: 0; box-shadow: 0 0 10px rgba(255,190,80,0.45); }
    #nk-bends { position: absolute; left: ${B.x}px; top: ${B.y}px; width: ${B.w}px; height: ${B.h}px; overflow: visible; }
    .bsc { stroke: #2a1a10; stroke-opacity: 0.55; stroke-linecap: round; }
    .bsg { stroke: ${S.goldHot}; stroke-opacity: 0.45; stroke-linecap: round; }
    .bss { stroke: #e9e4d6; stroke-linecap: round; }
    .bsh { stroke: #ffffff; stroke-linecap: round; }
    .ba { position: absolute; left: -9px; width: 0; height: 0; border-left: 9px solid transparent; border-right: 9px solid transparent; opacity: 0; }
    .ba.dn { border-top: 13px solid ${S.goldHot}; }
    .ba.up { border-bottom: 13px solid ${S.goldHot}; }
    .cm, .cmo, .cmi { position: absolute; left: 0; top: 0; width: 0; height: 0; }
    .cmo { opacity: 0; }
    .cmd { position: absolute; border-radius: 50%; }
    .cmd0 { width: 42px; height: 42px; margin: -21px 0 0 -21px;
      background: radial-gradient(circle, #ffffff 0%, #fff6d8 26%, rgba(255,214,128,0.95) 46%, rgba(255,176,64,0) 72%);
      box-shadow: 0 0 34px 14px rgba(255,204,112,0.6), 0 0 70px 26px rgba(255,170,60,0.25); }
    .cmd1, .cmd2, .cmd3, .cmd4, .cmd5 { background: radial-gradient(circle, rgba(255,250,228,0.95) 0%, rgba(255,210,120,0.6) 42%, rgba(255,170,60,0) 72%); }
    .cmd1 { width: 36px; height: 36px; margin: -18px 0 0 -18px; opacity: 0.7; }
    .cmd2 { width: 31px; height: 31px; margin: -15.5px 0 0 -15.5px; opacity: 0.52; }
    .cmd3 { width: 26px; height: 26px; margin: -13px 0 0 -13px; opacity: 0.38; }
    .cmd4 { width: 21px; height: 21px; margin: -10.5px 0 0 -10.5px; opacity: 0.26; }
    .cmd5 { width: 16px; height: 16px; margin: -8px 0 0 -8px; opacity: 0.16; }
    .lb { position: absolute; left: 40px; top: -74px; padding: 7px 16px; border-radius: 12px; white-space: nowrap; opacity: 0;
      background: rgba(22,16,24,0.9); border: 2px solid ${S.gold}; color: #fbf3e6; font-size: 32px; font-weight: 700; }
  </style>
  <div id="root" data-composition-id="neck" data-width="${S.width}" data-height="${S.height}">
    <div id="nk-cam" data-layout-allow-overflow data-layout-allow-overlap>
      <div id="nk-rig">
        <div id="nk-local">
          <img id="nk-art" src="assets/neck.svg" alt="" />
          ${fretLabelsHtml}
          ${bentStringsHtml ? `<svg id="nk-bends" viewBox="${B.x} ${B.y} ${B.w} ${B.h}" xmlns="http://www.w3.org/2000/svg">${bentStringsHtml}</svg>` : ""}
          ${markersHtml}
          ${cometHtml}
        </div>
      </div>
    </div>
  </div>
  <script type="application/json" id="neck-data">${JSON.stringify(neckData)}</script>
  <script>
    (function () {
      const data = JSON.parse(document.getElementById("neck-data").textContent);
      const tl = gsap.timeline({ paused: true });
      const IR = { immediateRender: false };
      tl.fromTo("#nk-cam", { x: data.cam0.x, y: data.cam0.y }, { x: data.cam0.x, y: data.cam0.y, duration: 0.01 }, 0);
      for (const c of data.cam) {
        tl.fromTo("#nk-cam", { x: c.x0, y: c.y0 }, { x: c.x1, y: c.y1, duration: c.d, ease: "sine.inOut", ...IR }, c.t);
      }
      const FOFF = { color: "${song.silhouette ? S.fretLabelOnImage : S.fretLabel}", scale: 1, textShadow: "${song.silhouette ? "0 0 8px rgba(13,12,29,0.95)" : "0 0 0px rgba(255,190,80,0)"}" };
      const FON = { color: "${S.goldHot}", scale: 1.16, textShadow: "0 0 14px rgba(255,190,80,0.95)" };
      for (const [f, ivs] of data.frets) {
        for (const [a, b] of ivs) {
          tl.fromTo("#fl" + f, FOFF, { ...FON, duration: 0.08, ease: "power2.out", ...IR }, a);
          if (b < data.D - 0.02) tl.fromTo("#fl" + f, FON, { ...FOFF, duration: 0.25, ease: "power1.out", ...IR }, b);
        }
      }
      for (const m of data.m) {
        const gh = "#gh" + m.id, dc = "#dc" + m.id, rg = "#rg" + m.id, mv = "#mv" + m.id, lb = "#lb" + m.id;
        const life = Math.max(0.04, m.ve - m.vs);
        if (m.gin != null) {
          tl.fromTo(gh, { opacity: 0, scale: 0.7 }, { opacity: 1, scale: 1, duration: Math.min(0.2, m.vs - m.gin), ease: "power2.out", ...IR }, m.gin);
          tl.fromTo(gh, { opacity: 1 }, { opacity: 0, duration: 0.06, ...IR }, m.vs);
        }
        if (m.tie) {
          tl.fromTo(dc, { opacity: 0, scale: 1 }, { opacity: 1, scale: 1, duration: 0.01, ...IR }, m.vs);
        } else {
          const pop = Math.min(0.16, life * 0.6);
          tl.fromTo(dc, { opacity: 0, scale: 0.55 }, { opacity: 1, scale: 1, duration: pop, ease: "back.out(2.2)", ...IR }, m.vs);
        }
        if (m.ve < data.D - 0.02) {
          const out = Math.min(0.18, Math.max(0.05, life * 0.5));
          tl.fromTo(dc, { opacity: 1, scale: 1 }, { opacity: 0, scale: 0.82, duration: out, ease: "power1.in", ...IR }, m.ve);
        }
        if (m.ring) {
          const ringLife = m.ve - m.vt;
          if (ringLife >= 0.4 && !m.bend) {
            tl.fromTo(rg, { opacity: 0.95, scale: 0.9 }, { opacity: 0.9, scale: 1.62, duration: 0.3, ease: "power2.out", ...IR }, m.vt);
            if (m.ve < data.D - 0.02) tl.fromTo(rg, { opacity: 0.9, scale: 1.62 }, { opacity: 0, scale: 1.9, duration: 0.2, ease: "power1.in", ...IR }, m.ve);
          } else {
            tl.fromTo(rg, { opacity: 0.95, scale: 0.9 }, { opacity: 0, scale: 2.1, duration: 0.5, ease: "power2.out", ...IR }, m.vt);
          }
        }
        if (m.sdx) {
          tl.fromTo(mv, { x: m.sdx }, { x: 0, duration: Math.max(0.05, m.vt - m.vs), ease: "power1.inOut", ...IR }, m.vs);
        }
        if (m.bend) {
          // the string is pushed sideways at the fret and the note rides with it; a faint ring stays on the fret
          const b = m.bend, bt = "#bt" + m.id, ba = "#ba" + m.id, bs = "#bs" + m.id;
          const lines = document.querySelectorAll(bs + " line");
          const ends = [], starts = [];
          lines.forEach((ln, i) => (i % 2 === 0 ? ends : starts).push(ln));
          const pushTo = (t, from, to, dur, ease) => {
            tl.fromTo(mv, { y: from }, { y: to, duration: dur, ease, ...IR }, t);
            tl.fromTo(ends, { attr: { y2: b.y + from } }, { attr: { y2: b.y + to }, duration: dur, ease, ...IR }, t);
            tl.fromTo(starts, { attr: { y1: b.y + from } }, { attr: { y1: b.y + to }, duration: dur, ease, ...IR }, t);
          };
          const rise = Math.min(0.2, Math.max(0.08, life * 0.45));
          const t0 = b.pre ? m.vs : m.vt;
          tl.fromTo(bs, { opacity: 0 }, { opacity: 1, duration: 0.06, ...IR }, t0);
          tl.fromTo(bt, { opacity: 0 }, { opacity: 0.45, duration: 0.1, ...IR }, t0);
          tl.fromTo(ba, { opacity: 0 }, { opacity: 1, duration: 0.1, ...IR }, t0);
          if (b.pre) pushTo(m.vs, b.px, b.px, 0.01, "none");
          else pushTo(m.vt, 0, b.px, rise, "power2.out");
          const endAt = b.rel != null ? b.rel : m.ve;
          const back = Math.min(0.22, Math.max(0.06, m.ve - endAt));
          if (endAt < data.D - 0.02) {
            pushTo(endAt, b.px, 0, back, "power2.inOut");
            tl.fromTo(bs, { opacity: 1 }, { opacity: 0, duration: 0.08, ...IR }, endAt + back);
            tl.fromTo(bt, { opacity: 0.45 }, { opacity: 0, duration: Math.min(0.12, back), ...IR }, endAt);
            tl.fromTo(ba, { opacity: 1 }, { opacity: 0, duration: Math.min(0.1, back), ...IR }, endAt);
          }
        }
        if (m.vib) {
          tl.fromTo(mv, { y: 0 }, { y: 4.5, duration: 0.045, ease: "sine.inOut", yoyo: true, repeat: m.vib.n * 2 - 1, ...IR }, m.vib.t0);
        }
        if (Array.isArray(m.lab)) {
          const [a, b] = m.lab;
          tl.fromTo(lb, { opacity: 0, x: -8 }, { opacity: 1, x: 0, duration: Math.min(0.14, (b - a) * 0.4), ease: "power2.out", ...IR }, a);
          if (b < data.D - 0.02) tl.fromTo(lb, { opacity: 1 }, { opacity: 0, duration: Math.min(0.15, (b - a) * 0.4), ...IR }, b - Math.min(0.15, (b - a) * 0.4));
        }
      }
      // comet: head (k=0) and three trailing glows, each a little later on the same path
      const [hx, hy] = data.hop;
      for (const f of data.fl) {
        const dur = f.t1 - f.t0;
        for (let k = 0; k < 6; k++) {
          const dk = k * 0.016, o = "#cmo" + k, i = "#cmi" + k;
          tl.fromTo(o, { x: f.ax, y: f.ay }, { x: f.bx, y: f.by, duration: dur, ease: "power1.inOut", ...IR }, f.t0 + dk);
          tl.fromTo(i, { x: 0, y: 0 }, { x: hx * f.h, y: hy * f.h, duration: dur / 2, ease: "sine.out", yoyo: true, repeat: 1, ...IR }, f.t0 + dk);
          if (f.fin) tl.fromTo(o, { opacity: 0 }, { opacity: 1, duration: 0.04, ...IR }, f.t0 + dk);
          if (f.fout && f.t1 + dk + 0.02 < data.D) tl.fromTo(o, { opacity: 1 }, { opacity: 0, duration: k ? 0.1 : 0.07, ease: "power1.in", ...IR }, f.t1 + dk);
        }
      }
      tl.set({}, {}, data.D);
      window.__timelines["neck"] = tl;
    })();
  </script>
</template>
`;

// ---------------------------------------------------------------- backdrop + header scenes
const hasLogo = !!song.logo;
const logoExt = hasLogo ? path.extname(song.logo) : "";
const logoSrc = hasLogo ? `assets/logo${logoExt}` : "";
// A dark logo (e.g. black on transparent) disappears on the navy header: tint it gold.
// style.logoTint: "auto" (default) | "gold" | "none"
function logoIsDark(file) {
  try {
    const out = execFileSync("python3", ["-c", `
import sys
from PIL import Image
im = Image.open(sys.argv[1]).convert("RGBA"); im.thumbnail((128, 128))
px = [p for p in im.getdata() if p[3] > 128]
lum = sum(0.2126*r + 0.7152*g + 0.0722*b for r, g, b, a in px) / max(1, len(px)) / 255
print(round(lum, 3), len(px))`, file], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().split(" ");
    return Number(out[1]) > 50 && Number(out[0]) < 0.3;
  } catch {
    return false;
  }
}
const logoTint = !hasLogo ? false : S.logoTint === "gold" ? true : S.logoTint === "none" ? false : logoIsDark(path.resolve(songDir, song.logo));

// second image: artist / brand silhouette (a trimmed transparent PNG, see silhouette.py)
function pngSize(file) {
  const b = fs.readFileSync(file);
  if (b.toString("ascii", 1, 4) !== "PNG") return null;
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
}
const hasSil = !!song.silhouette;
let sil = null;
if (hasSil) {
  const src = path.resolve(songDir, song.silhouette);
  const sz = pngSize(src) || { w: 600, h: 900 };
  let h = S.silhouetteHeight;
  let w = (h * sz.w) / sz.h;
  if (w > S.silhouetteMaxWidth) {
    w = S.silhouetteMaxWidth;
    h = (w * sz.h) / sz.w;
  }
  const left = Math.min(S.width - w * 0.62, S.silhouetteCx - w / 2);
  sil = { src, w: r1(w), h: r1(h), left: r1(left), top: S.silhouetteTop };
}
// The logo lives in the header (top left) only. The big background watermark is opt-in
// (style.watermark: true) and never shown together with the artist image, so they don't overlap.
const showMark = hasLogo && !sil && S.watermark === true;

const backdropHtml = `<template>
  <style>
    #root { position: absolute; inset: 0; overflow: hidden; }
    #bd-fill { position: absolute; inset: 0;
      background:
        radial-gradient(ellipse 900px 1000px at -60px ${S.height + 40}px, ${S.bgWarm} 0%, rgba(74,44,34,0.55) 38%, rgba(37,38,67,0) 72%),
        radial-gradient(ellipse 900px 700px at 70% 45%, rgba(48,48,86,0.55) 0%, rgba(37,38,67,0) 70%),
        linear-gradient(180deg, ${S.bg} 0%, ${S.bg} 55%, #221f37 100%); }
    #bd-mark { position: absolute; left: ${S.watermarkCx - S.watermarkSize / 2}px; top: ${S.watermarkCy - S.watermarkSize / 2}px;
      width: ${S.watermarkSize}px; height: ${S.watermarkSize}px; object-fit: contain; opacity: ${S.watermarkOpacity}; }
    #bd-sil { position: absolute; left: ${sil ? sil.left : 0}px; top: ${sil ? sil.top : 0}px; width: ${sil ? sil.w : 0}px; height: ${sil ? sil.h : 0}px;
      opacity: ${S.silhouetteOpacity}; }
    #bd-sil img { width: 100%; height: 100%; object-fit: contain; display: block;
      -webkit-mask-image: linear-gradient(180deg, #000 70%, transparent 100%); mask-image: linear-gradient(180deg, #000 70%, transparent 100%); }
  </style>
  <div id="root" data-composition-id="backdrop" data-width="${S.width}" data-height="${S.height}">
    <div id="bd-fill"></div>
    ${showMark ? `<img id="bd-mark" src="${logoSrc}" alt="" data-layout-ignore />` : ""}
    ${sil ? `<div id="bd-sil" data-layout-ignore><img src="assets/silhouette.png" alt="" /></div>` : ""}
  </div>
  <script>
    (function () {
      const tl = gsap.timeline({ paused: true });
      ${showMark ? `tl.fromTo("#bd-mark", { rotation: 0 }, { rotation: 6, duration: ${D}, ease: "none" }, 0);` : ""}
      ${sil ? `tl.fromTo("#bd-sil", { y: 0 }, { y: -14, duration: ${D}, ease: "sine.inOut" }, 0);` : ""}
      tl.set({}, {}, ${D});
      window.__timelines["backdrop"] = tl;
    })();
  </script>
</template>
`;

const subtitle = song.subtitle ?? [song.artist, song.section].filter(Boolean).join("  ·  ");
const headerVars = [
  { id: "title", type: "string", label: "Song title", default: song.title || "" },
  { id: "subtitle", type: "string", label: "Artist · section", default: subtitle },
];
const headerHtml = `<template>
  <style>
    #root { position: absolute; inset: 0; font-family: Inter, sans-serif; }
    #hd-logo { position: absolute; left: ${S.logoCx - S.logoSize / 2}px; top: ${S.logoCy - S.logoSize / 2}px; width: ${S.logoSize}px; height: ${S.logoSize}px; object-fit: contain; }
    #hd-title { position: absolute; left: ${S.logoCx + S.logoSize / 2 + 16}px; right: ${S.logoCx + S.logoSize / 2 + 16}px; top: ${S.titleY - S.titleSize * 0.62}px; text-align: center; color: ${S.cream};
      font-size: ${S.titleSize}px; font-weight: 700; line-height: 1.2; letter-spacing: -0.01em; white-space: nowrap; }
    #hd-sub { position: absolute; left: ${S.logoCx + S.logoSize / 2 + 16}px; right: ${S.logoCx + S.logoSize / 2 + 16}px; top: ${S.subtitleY - S.subtitleSize * 0.62}px; text-align: center; color: ${S.gold};
      font-size: ${S.subtitleSize}px; font-weight: 700; line-height: 1.2; white-space: pre; }
  </style>
  <div id="root" data-composition-id="header" data-width="${S.width}" data-height="${S.height}"
       data-composition-variables='${JSON.stringify(headerVars).replace(/'/g, "&#39;")}'>
    ${hasLogo ? (logoTint
      ? `<div id="hd-logo" role="img" aria-label="logo" style="background:${S.gold};-webkit-mask:url(${logoSrc}) center/contain no-repeat;mask:url(${logoSrc}) center/contain no-repeat;"></div>`
      : `<img id="hd-logo" src="${logoSrc}" alt="logo" />`) : ""}
    <div id="hd-title" data-var-text="title">${esc(song.title || "")}</div>
    <div id="hd-sub" data-var-text="subtitle">${esc(subtitle)}</div>
  </div>
  <script>
    (function () {
      const tl = gsap.timeline({ paused: true });
      tl.set({}, {}, ${D});
      window.__timelines["header"] = tl;
    })();
  </script>
</template>
`;

// ---------------------------------------------------------------- root
const audioSrcAbs = path.resolve(songDir, song.audio);
const audioExt = path.extname(audioSrcAbs) || ".mp3";
const host = (id, track) =>
  `<div id="${id}" data-composition-id="${id}" data-composition-src="compositions/${id}.html" data-start="0" data-duration="${D}" data-track-index="${track}" data-track-kind="graphics" data-width="${S.width}" data-height="${S.height}" style="z-index:${track + 1}"></div>`;

const indexHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=${S.width}, height=${S.height}" />
    <script src="https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js"></script>
    <style>
      * { margin: 0; padding: 0; box-sizing: border-box; }
      html, body { margin: 0; width: ${S.width}px; height: ${S.height}px; overflow: hidden; background: ${S.bg}; }
      #root { position: relative; width: 100%; height: 100%; font-family: Inter, sans-serif; }
    </style>
  </head>
  <body>
    <div id="root" data-composition-id="main" data-start="0" data-duration="${D}" data-width="${S.width}" data-height="${S.height}">
      ${host("backdrop", 0)}
      ${host("neck", 1)}
      ${host("tab", 2)}
      ${host("header", 3)}
      <audio id="song" class="clip" src="assets/song${audioExt}" data-start="0" data-duration="${D}" data-media-start="${clipStart}" data-track-index="4" data-volume="1" data-fade-in="${fadeIn}" data-fade-out="${fadeOut}"></audio>
    </div>
    <script>
      const tl = gsap.timeline({ paused: true });
      window.__timelines["main"] = tl;
    </script>
  </body>
</html>
`;

// ---------------------------------------------------------------- write
fs.mkdirSync(path.join(outDir, "compositions"), { recursive: true });
fs.mkdirSync(path.join(outDir, "assets"), { recursive: true });
fs.writeFileSync(path.join(outDir, "index.html"), indexHtml);
fs.writeFileSync(path.join(outDir, "compositions/backdrop.html"), backdropHtml);
fs.writeFileSync(path.join(outDir, "compositions/neck.html"), neckHtml);
fs.writeFileSync(path.join(outDir, "compositions/tab.html"), tabHtml);
fs.writeFileSync(path.join(outDir, "compositions/header.html"), headerHtml);
fs.writeFileSync(path.join(outDir, "assets/neck.svg"), neckSvg(S));
fs.copyFileSync(audioSrcAbs, path.join(outDir, `assets/song${audioExt}`));
if (hasLogo) {
  // copy, trimming empty transparent padding so the logo fills its header box
  const src = path.resolve(songDir, song.logo);
  const dst = path.join(outDir, `assets/logo${logoExt}`);
  let trimmed = false;
  try {
    execFileSync("python3", ["-c", `
import sys
from PIL import Image
im = Image.open(sys.argv[1])
if im.mode in ("RGBA", "LA") or "transparency" in im.info:
    im = im.convert("RGBA")
    box = im.getchannel("A").point(lambda v: 255 if v > 24 else 0).getbbox()
    if box:
        p = max(2, round(0.02 * max(box[2] - box[0], box[3] - box[1])))
        im = im.crop((max(0, box[0] - p), max(0, box[1] - p), min(im.width, box[2] + p), min(im.height, box[3] + p)))
        im.save(sys.argv[2], "PNG")
        sys.exit(0)
sys.exit(3)`, src, dst], { stdio: "ignore" });
    trimmed = true;
  } catch {}
  if (!trimmed) fs.copyFileSync(src, dst);
}
if (sil) fs.copyFileSync(sil.src, path.join(outDir, "assets/silhouette.png"));
if (!fs.existsSync(path.join(outDir, "hyperframes.json"))) {
  fs.writeFileSync(
    path.join(outDir, "hyperframes.json"),
    JSON.stringify({ $schema: "https://hyperframes.heygen.com/schema/hyperframes.json", paths: { blocks: "compositions", assets: "assets" }, authoringSkill: "hyperframes" }, null, 2) + "\n",
  );
}
fs.writeFileSync(path.join(outDir, "song.json"), JSON.stringify(song, null, 1) + "\n");

const techCount = markers.filter((m) => m.text).length;
console.log(
  JSON.stringify(
    {
      ok: true,
      out: outDir,
      duration: D,
      clip: { start: clipStart, end: clipEnd },
      notes: notes.length,
      onsets: groups.length,
      techniqueLabels: techCount,
      cameraMoves: cam.length,
      countIn: !!countData,
      droppedOutsideClip: raw.length - notes.length,
    },
    null,
    2,
  ),
);
