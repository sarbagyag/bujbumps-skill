# Syncing the tab to the recording

The video is only as good as the note times. A tab chip that lights up 100 ms late reads as wrong to a guitarist.

## How `sync.py align` works

1. **Features** come from the audio (or `--stem`) between `--from` and `--to`:
   - A constant-Q spectrogram, whitened, with harmonics summed. Each frame is z-scored, which gives "how much is this pitch sounding now".
   - An onset strength curve (pick attacks).
   - A beat-tracked 16th-note grid. Its weight depends on how well the grid explains the onsets.
2. **Events**: notes are grouped into onsets (chords count as one event). Each event has an attack weight: 1 for a picked note, 0.45 for hammer-on/pull-off/slide, 0 for a tie.
3. **Reward** for an event starting at frame f:
   - its pitch appears just after f and not just before;
   - an attack at f;
   - f is on the 16th grid;
   - its pitch holds over its own segment.

   A penalty applies for strong attacks between two events that no tab note explains.
4. **Dynamic programming** places all events in order to maximise the total reward, plus a spacing prior:
   - **score** mode (Guitar Pro/MusicXML): fit a global offset and tempo (±2.5%, set with `--tempo-range`). Re-fit the offset per ~8 s phrase to follow a live band's drift. Then let each note move at most `--band` (0.09 s) under a strong rhythm prior (`--rhythm` 6).
   - **columns** mode (ASCII): the column distance between notes is a weak prior (λ 0.03, then 0.08 after re-estimating seconds per column). Mostly audio decides.
   - **refine** mode (notes already have `t`): small moves only (±0.25 s).
5. **Writes** `t` on each note, converts `bars` and vibrato lengths, and sets `clip` if absent. It also writes a `sync` block: mode, window, pitchMatch, attackMatch, and `weakNotes` (indices with little evidence).

Measured on a dense full-band mix (no stem), compared with a hand-timed reference:

| input | within 50 ms | within 100 ms |
| --- | --- | --- |
| Guitar Pro / MusicXML (score mode) | ~77% | ~95% |
| ASCII tab (columns mode) | ~45–50% | ~60% |

An isolated guitar stem raises both a lot.

## Verify, every time

- `--report sync.png` (or `sync.py report song.json --png sync.png --secs 8`) draws one row per 8 s:
  - pitch energy (blue) by MIDI note;
  - an orange box per note at its string+fret pitch, from `t` to the next note;
  - white lines at onsets, and the onset curve at the bottom.

  Read the image. Good: boxes sit on blue traces and start at spikes. Bad: boxes over darkness, a run of boxes one note out of step with the traces, or a phrase that is uniformly early or late.
- `hf snapshot --at <t>` at a few note times: the gold chip must be on the playhead.
- Have the person watch the preview (`hf preview --background`) with sound. Their ears are the final check.

## Fixing

| symptom | fix |
| --- | --- |
| everything early or late by the same amount | `sync.py shift song.json --by 0.08` (positive = later) |
| aligned to the wrong part of a long song | `align --from 125 --to 170` around the real section |
| one phrase off by a note or more | find a clear note in it in the report (a long bend, a lone high note) and `align … --pin IDX=SEC` (IDX = 0-based index of the note in time order; repeatable), then align again |
| fine overall but slightly ragged | add `--quantize` (snaps picked notes to the 16th grid when within 40 ms) |
| ASCII tab with many weak notes | ask for a GP/MusicXML file or a guitar stem; or pin a note every bar or two |
| score tempo far from the recording (e.g. the tab is notated at half speed) | `--tempo-range 0.45 0.55`, or fix the tempo in the score |
| the person knows exact times | write `t` into song.json directly and run `align` again (refine mode keeps moves small), or skip align |

After any fix, rebuild: `node build.mjs song.json --out <proj>`.

## Gotchas

- `t` is absolute time in the audio file. `clip.start` is where the video begins; build subtracts it.
- When timing notes from a reference video with ffmpeg, extract frames with `-ss` before `-i` on the *stream timestamps*. Frame-index arithmetic with the `fps` filter once read 0.2 s early because of a non-zero stream `start_time`. Evenly spaced 16ths hide such an offset: every note still "matches" a neighbouring onset.
- A recording that is not at standard pitch (e.g. a half-step down) needs `tuning` set to match. Otherwise the pitch evidence is wrong everywhere.
