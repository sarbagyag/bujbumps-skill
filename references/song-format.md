# song.json

The single source of truth: `build.mjs` reads it and `sync.py` writes the times into it. Edit it and rebuild.

```jsonc
{
  "title": "Song", "artist": "Band", "section": "Guitar Solo",   // header: title, "artist · section"
  "subtitle": "…",            // optional: replaces "artist · section"
  "audio": "song.mp3",        // relative to song.json
  "logo": "logo.png",         // optional; also used as the background watermark
  "silhouette": "silhouette.png", // optional; transparent PNG from scripts/silhouette.py, drawn behind the neck
  "tuning": ["E4","B3","G3","D3","A2","E2"],   // string 1 (high e) first; sync uses it for pitch
  "stringNames": ["e","B","G","D","A","E"],    // labels on the tab panel
  "countIn": false,          // default; or {"text": "Solo starts in", "max": 4} for a 3-2-1 pill (video opens 3.5 s early)
  "lead": 3.5,                // seconds shown before the first note (default 3.5)
  "clip": {"start": 120.4, "end": 168.0},     // the part of the audio the video uses (absolute seconds)
  "bars": [3.52, 6.77],       // bar-line times in seconds (tab2json gives cols/beats, sync converts)
  "style": {"pxPerSecond": 480},               // overrides of DEFAULT_STYLE (scripts/lib/geometry.mjs)
  "notes": [ … ]
}
```

## Notes

| key | meaning |
| --- | --- |
| `t` | onset in seconds in the **audio file** (not the clip). Written by sync.py. |
| `s` | string 1–6, **1 = high e** |
| `f` | fret (0 = open) |
| `h` / `p` | hammer-on / pull-off *into* this note (arc from the previous note on the string) |
| `slide` | slide into this note from the previous note on the string (1); the disc glides on the neck |
| `bend` | bend amount in steps: 0.5 half, 1 full, 1.5, 2 |
| `pre` | pre-bend (bent before picking) |
| `release` | release the bend during this note |
| `hold` | seconds the bend is held, for the dashed hold line (defaults to the note's length) |
| `tie` | held over from the previous note on the string, not re-picked: chip in parentheses, no new attack |
| `vib` | vibrato: 1 = for the note's length, or a number of seconds |
| `pm` | palm mute (consecutive pm notes share one "P.M. ----" bracket) |
| `ghost` | ghost note, shown as `(f)` |
| `x` | dead/muted note |
| `harm` | harmonic ("N" natural, "A" artificial), shown as `<f>` |
| `tap` | right-hand tap |
| `d` | optional: on the **last** note, how long the video holds after it (seconds) |
| `label` | text for the neck pill, overriding the automatic one; `""` hides it |

Draft-only keys, removed or ignored after sync:
- `col`: the column in an ASCII tab.
- `beat` / `ts`: the score position in quarter notes / score seconds.
- `vibCols`: vibrato length in tab columns.

Chords are notes with the same `t` (within 12 ms).

## ASCII tab conventions (tab2json)

- A system is 4 or more lines like `e|---…`, read with string 1 (highest) on top. Names before `|` are optional; a `:` also works.
- `|` on at least 70% of the strings in one column is a bar line.
- Systems follow one another in time. Text and blank lines between them are ignored.
- The line above a system can carry `PM----` / `P.M.` spans; the notes under a span are palm-muted.

Note tokens:

| token | meaning |
| --- | --- |
| `7`, `12` | fret |
| `7b9`, `7^9` | bend from 7 to sound like 9 (`bend` = (9 − 7) / 2) |
| `7b9r7` | bend and release |
| `(7)` right after a bent 7 on that string | tie: hold the bend. `(7)r7` releases it |
| `(7)` otherwise | ghost note |
| `5h7`, `7p5` | hammer-on / pull-off |
| `5/7`, `7\5`, `5s7` | slide up / down |
| `9~~~` | vibrato; the number of `~` sets its length |
| `<12>` | natural harmonic |
| `x` | dead note |
| `t12` | tap |

ASCII tab has **no rhythm**: horizontal spacing is only a hint. Where possible, ask for a Guitar Pro / MusicXML file (Songsterr and Ultimate Guitar "Pro" tabs export .gp). Otherwise space the tab roughly in proportion to time, because sync uses the spacing as a soft prior.

## Guitar Pro / MusicXML / AlphaTex (tab2json via alphaTab)

- Picks the track whose name contains lead/solo, else the first guitar track. See `--list-tracks` and `--track N`.
- `--from-bar/--to-bar` (1-based) cut a section.
- The tempo map is honoured: `ts` = score seconds.
- Bends, releases, pre-bends, hammer/pull, slides, vibrato, palm mute, ties, dead, ghost, harmonics and taps come straight from the file.
