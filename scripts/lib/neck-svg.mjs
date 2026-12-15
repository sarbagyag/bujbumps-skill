// Procedural guitar neck + partial body, drawn in neck-local coordinates.
// Output is a standalone SVG (no text, no external refs) used as an <img>, so
// the browser rasterises it once and the camera only moves a cached bitmap.
import { makeGeometry } from "./geometry.mjs";

export const NECK_SVG_BOX = { x: -420, y: -1100, w: 3820, h: 2200 };

const f = (n) => Math.round(n * 100) / 100;

export function neckSvg(style) {
  const g = makeGeometry(style);
  const { fretX, halfWidth, stringY, boardEnd, nFrets, L } = g;
  const B = NECK_SVG_BOX;
  const parts = [];

  // ---------- defs ----------
  parts.push(`<defs>
  <linearGradient id="wood" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#20110a"/>
    <stop offset="0.08" stop-color="#3a2114"/>
    <stop offset="0.5" stop-color="#4a2a17"/>
    <stop offset="0.92" stop-color="#3a2114"/>
    <stop offset="1" stop-color="#1a0d07"/>
  </linearGradient>
  <linearGradient id="woodLen" x1="0" y1="0" x2="1" y2="0">
    <stop offset="0" stop-color="#000" stop-opacity="0.25"/>
    <stop offset="0.5" stop-color="#000" stop-opacity="0"/>
    <stop offset="1" stop-color="#000" stop-opacity="0.18"/>
  </linearGradient>
  <filter id="grain" x="0" y="0" width="1" height="1">
    <feTurbulence type="fractalNoise" baseFrequency="0.0016 0.085" numOctaves="3" seed="11" result="n"/>
    <feColorMatrix in="n" type="matrix" values="0 0 0 0 0.16  0 0 0 0 0.08  0 0 0 0 0.03  0 0 0 1.6 -0.55"/>
    <feComposite in2="SourceGraphic" operator="in"/>
  </filter>
  <filter id="grainLight" x="0" y="0" width="1" height="1">
    <feTurbulence type="fractalNoise" baseFrequency="0.0022 0.14" numOctaves="2" seed="4" result="n"/>
    <feColorMatrix in="n" type="matrix" values="0 0 0 0 0.62  0 0 0 0 0.38  0 0 0 0 0.2  0 0 0 1.3 -0.7"/>
    <feComposite in2="SourceGraphic" operator="in"/>
  </filter>
  <filter id="soft" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="26"/></filter>
  <filter id="soft2" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="2.2"/></filter>
  <linearGradient id="fret" x1="0" y1="0" x2="1" y2="0">
    <stop offset="0" stop-color="#5d5d60"/>
    <stop offset="0.35" stop-color="#e9e9ec"/>
    <stop offset="0.55" stop-color="#ffffff"/>
    <stop offset="1" stop-color="#77777b"/>
  </linearGradient>
  <radialGradient id="body" cx="0.35" cy="0.4" r="0.8">
    <stop offset="0" stop-color="#2b2b2e"/>
    <stop offset="0.55" stop-color="#121214"/>
    <stop offset="1" stop-color="#050506"/>
  </radialGradient>
  <linearGradient id="guard" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="#fbfaf6"/>
    <stop offset="1" stop-color="#d9d6cf"/>
  </linearGradient>
  <linearGradient id="pickup" x1="0" y1="0" x2="1" y2="0">
    <stop offset="0" stop-color="#e9e6dd"/>
    <stop offset="0.5" stop-color="#ffffff"/>
    <stop offset="1" stop-color="#cfcbc1"/>
  </linearGradient>
  <linearGradient id="brandGold" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#fff0c2"/>
    <stop offset="0.45" stop-color="#f2c062"/>
    <stop offset="1" stop-color="#b9792a"/>
  </linearGradient>
  <radialGradient id="pearl" cx="0.4" cy="0.35" r="0.7">
    <stop offset="0" stop-color="#ffffff"/>
    <stop offset="1" stop-color="#cfc6b8"/>
  </radialGradient>
</defs>`);

  // ---------- body outline (generic offset double-cutaway, mostly off-frame) ----------
  const body = `M ${fretX(16)} ${halfWidth(fretX(16)) - 4}
    C ${fretX(15)} ${halfWidth(1500) + 70}, 1350 320, 1355 420
    C 1360 530, 1540 600, 1780 615
    C 2060 635, 2260 560, 2520 600
    C 2860 650, 3150 760, 3400 700
    L 3400 -720
    C 3150 -760, 2860 -680, 2600 -620
    C 2400 -580, 2260 -660, 2120 -640
    C 1990 -620, ${boardEnd - 10} -470, ${boardEnd + 6} -330
    C ${boardEnd + 14} -260, ${boardEnd + 4} ${-halfWidth(boardEnd) - 20}, ${boardEnd - 20} ${-halfWidth(boardEnd) + 4}
    Z`;
  const guard = `M ${boardEnd - 10} ${halfWidth(boardEnd) + 4}
    C ${boardEnd + 40} 300, ${boardEnd + 90} 430, ${boardEnd + 220} 470
    C 2300 500, 2500 420, 2700 450
    C 2850 470, 2950 440, 3050 430
    L 3050 -420
    C 2650 -470, 2400 -400, 2250 -450
    C 2100 -500, ${boardEnd + 40} -420, ${boardEnd + 30} -300
    C ${boardEnd + 26} -250, ${boardEnd + 10} ${-halfWidth(boardEnd) - 8}, ${boardEnd - 10} ${-halfWidth(boardEnd)}
    Z`;
  const boardPoly = `M -6 ${-halfWidth(0)} L ${boardEnd} ${-halfWidth(boardEnd)} L ${boardEnd} ${halfWidth(boardEnd)} L -6 ${halfWidth(0)} Z`;

  // shadow of everything onto the backdrop (light from the upper right)
  parts.push(`<g opacity="0.62" filter="url(#soft)" transform="translate(-18 46)">
    <path d="${body}" fill="#000"/>
    <path d="M -420 ${-halfWidth(0) - 4} L ${boardEnd + 40} ${-halfWidth(boardEnd) - 4} L ${boardEnd + 40} ${halfWidth(boardEnd) + 4} L -420 ${halfWidth(0) + 4} Z" fill="#000"/>
  </g>`);

  // body + edge light
  parts.push(`<path d="${body}" fill="url(#body)"/>`);
  parts.push(`<path d="${body}" fill="none" stroke="#f3e6cc" stroke-opacity="0.55" stroke-width="3"/>`);
  parts.push(`<path d="${body}" fill="none" stroke="#000" stroke-opacity="0.6" stroke-width="10" transform="translate(0 6)" filter="url(#soft2)"/>`);
  // brand text on the bass-side horn (gold, like a decal), read along the neck
  const brand = String(style.guitarText || "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const brandFont = `font-family="'Avenir Next', 'Helvetica Neue', Helvetica, Arial, sans-serif" font-weight="800" font-style="italic"`;
  if (brand) {
    const bx = (fretX(16) + boardEnd) / 2 - 55;
    const by = halfWidth(bx) + 118;
    parts.push(`<text x="${f(bx)}" y="${f(by + 4)}" ${brandFont} font-size="52" text-anchor="middle" letter-spacing="1" fill="#000" opacity="0.55" filter="url(#soft2)">${brand}</text>`);
    parts.push(`<text x="${f(bx)}" y="${f(by)}" ${brandFont} font-size="52" text-anchor="middle" letter-spacing="1" fill="url(#brandGold)" stroke="#5a3a12" stroke-width="1.2">${brand}</text>`);
  }
  // pickguard
  parts.push(`<path d="${guard}" fill="#000" opacity="0.45" transform="translate(-4 10)" filter="url(#soft2)"/>`);
  parts.push(`<path d="${guard}" fill="url(#guard)"/>`);
  parts.push(`<path d="${guard}" fill="none" stroke="#8c8a84" stroke-width="2.5"/>`);
  // pickups (single coils)
  for (const [px, tilt] of [
    [2120, 0],
    [2470, 0],
    [2830, -8],
  ]) {
    const hw = 2.5 * style.bridgeSpacing + 22;
    parts.push(`<g transform="rotate(${tilt} ${px} 0)">
      <rect x="${px - 38}" y="${-hw - 4}" width="76" height="${2 * hw + 8}" rx="34" fill="#000" opacity="0.4" filter="url(#soft2)" transform="translate(-3 8)"/>
      <rect x="${px - 36}" y="${-hw}" width="72" height="${2 * hw}" rx="32" fill="url(#pickup)" stroke="#a9a497" stroke-width="2"/>
      ${[1, 2, 3, 4, 5, 6].map((s) => `<circle cx="${px}" cy="${f(stringY(s, px))}" r="8" fill="#9a9a9a" stroke="#606060" stroke-width="1.5"/>`).join("")}
    </g>`);
  }
  // headstock/neck wood beyond the nut (barely visible)
  parts.push(`<path d="M -420 ${-halfWidth(0) - 2} L 0 ${-halfWidth(0) - 2} L 0 ${halfWidth(0) + 2} L -420 ${halfWidth(0) + 2} Z" fill="#6b4422"/>`);
  parts.push(`<path d="M -420 ${-halfWidth(0) - 2} L 0 ${-halfWidth(0) - 2} L 0 ${halfWidth(0) + 2} L -420 ${halfWidth(0) + 2} Z" fill="url(#wood)" opacity="0.4"/>`);

  // the same brand on the headstock wood past the nut (seen when the camera is near the nut)
  if (brand) {
    parts.push(`<text x="-150" y="13" ${brandFont} font-size="36" text-anchor="middle" letter-spacing="1" fill="url(#brandGold)" stroke="#4a2c0e" stroke-width="1" opacity="0.95">${brand}</text>`);
  }

  // ---------- fretboard ----------
  parts.push(`<path d="${boardPoly}" fill="url(#wood)"/>`);
  parts.push(`<path d="${boardPoly}" fill="#000" filter="url(#grain)"/>`);
  parts.push(`<path d="${boardPoly}" fill="#000" filter="url(#grainLight)" opacity="0.55"/>`);
  parts.push(`<path d="${boardPoly}" fill="url(#woodLen)"/>`);
  // binding
  parts.push(`<path d="M -6 ${-halfWidth(0) + 1.5} L ${boardEnd} ${-halfWidth(boardEnd) + 1.5}" stroke="#efe2c6" stroke-width="3.5" stroke-opacity="0.85"/>`);
  parts.push(`<path d="M -6 ${halfWidth(0) - 1.5} L ${boardEnd} ${halfWidth(boardEnd) - 1.5}" stroke="#d9c7a4" stroke-width="3.5" stroke-opacity="0.7"/>`);
  parts.push(`<path d="M ${boardEnd} ${-halfWidth(boardEnd)} L ${boardEnd} ${halfWidth(boardEnd)}" stroke="#000" stroke-width="5" stroke-opacity="0.5"/>`);

  // inlays
  const single = [3, 5, 7, 9, 15, 17, 19, 21].filter((n) => n <= nFrets);
  for (const n of single) {
    const x = (fretX(n - 1) + fretX(n)) / 2;
    parts.push(`<circle cx="${f(x)}" cy="0" r="8.5" fill="url(#pearl)" opacity="0.92"/>`);
  }
  if (nFrets >= 12) {
    const x = (fretX(11) + fretX(12)) / 2;
    for (const y of [-0.42, 0.42]) parts.push(`<circle cx="${f(x)}" cy="${f(y * halfWidth(x))}" r="8.5" fill="url(#pearl)" opacity="0.92"/>`);
  }

  // nut
  parts.push(`<rect x="-14" y="${-halfWidth(0) - 3}" width="16" height="${2 * halfWidth(0) + 6}" fill="#efe7d3" stroke="#b9ad92" stroke-width="1.5"/>`);

  // frets: shadow, wire
  for (let n = 1; n <= nFrets; n++) {
    const x = fretX(n);
    const hw = halfWidth(x);
    parts.push(`<rect x="${f(x + 3)}" y="${f(-hw + 2)}" width="7" height="${f(2 * hw - 4)}" fill="#000" opacity="0.38" filter="url(#soft2)"/>`);
    parts.push(`<rect x="${f(x - 4)}" y="${f(-hw)}" width="8" height="${f(2 * hw)}" rx="2" fill="url(#fret)"/>`);
  }

  // strings (on top of everything): shadow, core, highlight; wound strings get a ribbed overlay
  const gauges = [2.2, 2.8, 3.6, 4.4, 5.2, 6.0];
  const wound = [false, false, true, true, true, true];
  const x0 = -420;
  const x1 = 3400;
  for (let s = 6; s >= 1; s--) {
    const y0 = stringY(s, x0);
    const y1 = stringY(s, x1);
    const w = gauges[s - 1];
    parts.push(`<line x1="${x0}" y1="${f(y0 + 5)}" x2="${x1}" y2="${f(y1 + 5)}" stroke="#000" stroke-opacity="0.55" stroke-width="${w + 1.5}" filter="url(#soft2)"/>`);
    parts.push(`<line x1="${x0}" y1="${f(y0)}" x2="${x1}" y2="${f(y1)}" stroke="#8d8d92" stroke-width="${w}"/>`);
    if (wound[s - 1]) {
      parts.push(`<line x1="${x0}" y1="${f(y0)}" x2="${x1}" y2="${f(y1)}" stroke="#3b3b3f" stroke-opacity="0.65" stroke-width="${w}" stroke-dasharray="1.3 1.7"/>`);
    }
    parts.push(`<line x1="${x0}" y1="${f(y0 - w * 0.22)}" x2="${x1}" y2="${f(y1 - w * 0.22)}" stroke="#ffffff" stroke-opacity="0.9" stroke-width="${f(Math.max(0.9, w * 0.32))}"/>`);
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${B.w}" height="${B.h}" viewBox="${B.x} ${B.y} ${B.w} ${B.h}">\n${parts.join("\n")}\n</svg>\n`;
}
