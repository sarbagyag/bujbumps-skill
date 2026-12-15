// Shared geometry for the guitar-tab video style.
// Neck-local coordinates: x runs from the nut (x = 0) toward the body, y runs
// across the strings. y < 0 is the high-e side, y > 0 the low-E side. The rig is
// rotated by `neckAngle` degrees clockwise on screen, so the nut sits top-left,
// the body bottom-right, the high-e edge faces up-right.

export const DEFAULT_STYLE = {
  width: 1080,
  height: 1920,
  fps: 30,

  // palette (sampled from the reference video)
  bg: "#252643",
  bgPanel: "#282946",
  bgWarm: "#4a2c22",
  gold: "#ecb24c",
  goldLight: "#fbd38a",
  goldHot: "#ffc861",
  cream: "#ebdac3",
  chipBg: "#1c1c36",
  staffLine: "rgba(196,160,104,0.42)",
  fretLabel: "#9c8062",

  // header
  logoSize: 168, // header logo, top left (the only place the logo appears unless watermark: true)
  logoCx: 108,
  logoCy: 95,
  logoTint: "auto", // "auto": a dark logo is tinted gold so it shows on the navy header; "gold" | "none"
  titleY: 90,
  titleSize: 64,
  subtitleY: 150,
  subtitleSize: 32,

  // tab panel
  panelTop: 190,
  panelBottom: 559,
  firstStringY: 266.5, // absolute y of the top tab line (high e)
  stringGap: 53,
  playheadX: 300,
  pxPerSecond: 436,
  chipSize: 34,

  // neck
  neckAngle: 44, // degrees, clockwise
  scaleLength: 2550, // px, nut to bridge (fret spacing follows the real 12-TET rule)
  frets: 22,
  halfWidthNut: 146,
  stringInset: 18,
  bridgeSpacing: 60,
  anchorX: 370, // screen point where the camera focus sits (on the neck centreline)
  anchorY: 1145,
  restFocusFret: 12,
  cameraDeadzone: 90, // px along the neck before the camera follows
  // brand text printed on the guitar (body horn + headstock); "" for none
  guitarText: "", // set yours once in config.json: {"style": {"guitarText": "@you"}}
  // the music fades out over the last audioFadeOut s (always; minimum 0.5 s); the video keeps `tail` s after the last note
  audioFadeOut: 2,
  audioFadeIn: 0.08,
  tail: 2.5,
  // the comet: a glowing ball that hops from note to note on the neck
  comet: true,
  cometMaxFlight: 0.24, // longest flight (s); shorter when notes are fast
  // second image: artist / brand image in the upper-right, behind the neck
  silhouetteCx: 790,
  silhouetteTop: 585,
  silhouetteHeight: 960,
  silhouetteMaxWidth: 660,
  silhouetteOpacity: 0.35,
  fretLabelOnImage: "#bfa98d", // idle fret numbers a little lighter when an image sits behind them // the image as-is, faded; its bottom also fades out
  cameraMinFret: 5,
  cameraMinFretOpen: 2, // lowest camera focus when the song has open-string notes (keeps the nut in view)
  cameraMaxFret: 17,
  lookahead: 3, // upcoming notes drawn as ghost rings
  bendToward: "low", // "low": G/B/e bends push toward the low strings (real technique); "high": the opposite side

  // big rotating logo watermark behind the neck: off by default, never with an artist image
  watermark: false,
  watermarkCx: 905,
  watermarkCy: 880,
  watermarkSize: 680,
  watermarkOpacity: 0.24,

  // count-in
  countInMax: 4,
  countX: 580,
  fretLabelGap: 96, // px from the high-e edge to the centre of the fret numbers
};

export function makeGeometry(style) {
  const L = style.scaleLength;
  const nFrets = style.frets;
  const fretX = (n) => (n <= 0 ? 0 : L * (1 - Math.pow(2, -n / 12)));
  const boardEnd = fretX(nFrets) + 34;
  const spreadNut = (2 * (style.halfWidthNut - style.stringInset)) / 5;
  const spreadBridge = style.bridgeSpacing;
  // half width of the fretboard at x (it tapers like the strings do)
  const hwBridge = 2.5 * spreadBridge + style.stringInset;
  const halfWidth = (x) => style.halfWidthNut + (hwBridge - style.halfWidthNut) * (x / L);
  // string 1 = high e (top line of the tab), string 6 = low E
  const stringY = (s, x) => {
    const yn = -2.5 * spreadNut + (s - 1) * spreadNut;
    const yb = -2.5 * spreadBridge + (s - 1) * spreadBridge;
    return yn + (yb - yn) * (x / L);
  };
  const stringGapAt = (x) => spreadNut + (spreadBridge - spreadNut) * (x / L);
  const fretMid = (n) => (n <= 0 ? -22 : (fretX(n - 1) + fretX(n)) / 2);
  // where a fretting finger sits: just behind the fret wire
  const noteX = (f) => (f <= 0 ? -26 : fretX(f) - 0.3 * (fretX(f) - fretX(f - 1)));
  const rad = (style.neckAngle * Math.PI) / 180;
  const axis = { x: Math.cos(rad), y: Math.sin(rad) };
  return { L, nFrets, fretX, boardEnd, halfWidth, stringY, stringGapAt, fretMid, noteX, rad, axis };
}
