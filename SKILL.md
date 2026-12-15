---
name: guitar-tab-video
description: Make a vertical (1080x1920) guitar-tab tutorial video from a song's audio (mp3/wav/m4a) plus its tab (ASCII tab text, Guitar Pro .gp/.gp5/.gpx, MusicXML or AlphaTex). It shows a scrolling tab strip with a gold playhead and an animated fretboard that lights up each note with technique labels (bend, hammer-on, pull-off, slide, vibrato, palm mute), synced to the recording and rendered with HyperFrames. Use for "guitar tab video", "solo tutorial video", "visual tab", "animate this tab", "fretboard video", "make a tab video for this song", or reels/shorts that teach a riff or solo.
---

# Guitar tab tutorial video

The style: a dark navy vertical video. At the top is a title and artist/section header with the logo top left. Below it, a tab panel scrolls right-to-left past a fixed gold playhead, and the note being played turns gold. Under that, a diagonal guitar neck shows the active note as a gold disc with a technique pill, ghost rings preview the next notes, a glowing ball hops from note to note, and the camera glides along the neck. An optional artist photo sits faded behind the neck. The video starts right at the first note (a "Solo starts in 3 2 1" count-in is opt-in). `references/style.md` lists every measured number.

The pipeline is **tab → song.json → timed song.json → HyperFrames project → mp4**. `song.json` is the single source of truth. To change anything, edit it (or `style` inside it) and re-run `build.mjs`. Never hand-edit the generated `compositions/*.html`: the next build overwrites them.

`SK=~/.claude/skills/guitar-tab-video/scripts`. HyperFrames CLI: `node ~/.claude/skills/hyperframes/scripts/plugin-cli.mjs <cmd>`, called `hf` below. Read the `hyperframes` skill first; it covers the usage-note beacon and the render rules.

**Setup and per-person settings.** `sh ~/.claude/skills/guitar-tab-video/setup.sh` checks the tools and installs the Node and Python parts. `--transcribe` adds Generate from audio, `--cache DIR` puts weights, stems and venvs on another disk, and `--handle @name` sets the text on the guitar. The person's settings live in `config.json` in the skill folder, which is not in git (template: `config.example.json`):
- `cacheDir`;
- `transcribePython`;
- `hyperframesCli`;
- `python`;
- `style`, the person's default look, e.g. `{"guitarText": "@name"}`.

Read it rather than assuming paths. Install anything big (venvs, model weights) under `cacheDir`.

## 0. Gather

- **Audio**: the song (mp3/wav/m4a/flac). An isolated guitar stem, if the person has one, makes sync far more reliable (`--stem`).
- **Tab**: a file or pasted text.
  - Guitar Pro / MusicXML is best, because it carries rhythm.
  - ASCII tab only gives order, so sync has to infer timing.
  - Pasted text: save it to `tab.txt`.
  - **Pictures of a tab** (screenshots, scans, phone photos): see "Tab from images" below.
- **Title, artist, section label** (e.g. "Guitar Solo"), plus up to two images. Ask only for what isn't given.
  - **Logo**: the band or brand mark (PNG with transparency is best). It appears once, top left in the header (`logoSize`, default 168). A dark logo is tinted gold so it shows on the navy header (`logoTint`: "auto", "gold" or "none"). A big rotating watermark behind the neck is opt-in (`"style": {"watermark": true}`) and is never used together with the silhouette. With no logo, the header shows text only.
  - **Silhouette** (optional): the artist or a brand figure. It is shown as the image itself, faded (`silhouetteOpacity`, default 0.35, with its bottom fading out), in the upper right behind the neck. The logo is not repeated there. Prepare it with `python3 $SK/silhouette.py photo.jpg --out silhouette.png`. The image is kept as it is: a plain photo only gets its edges feathered, and a transparent PNG is only trimmed. Add `--cutout` to remove the background locally with `hyperframes remove-background` (u2net). That works on clean shots but leaves patches on busy stage photos, so it is off by default. Then set `"silhouette": "silhouette.png"` in song.json.
- **Where in the song** the tab plays, if known: a start time, or "the solo at 2:10". This is the best help for sync on long songs (`--from/--to`).
- First run only: `sh ~/.claude/skills/guitar-tab-video/setup.sh` (or at least `cd $SK && npm install`, alphaTab for Guitar Pro/MusicXML).

## 1. Project and draft

```bash
hf init <proj> --skip-skills --skill=hyperframes && rm <proj>/index.html   # build writes its own
node $SK/tab2json.mjs tab.gp5 --out song.json --audio song.mp3 --title "…" --artist "…" --section "Guitar Solo" --logo logo.png
#   Guitar Pro with several tracks: --list-tracks, then --track N.  A section only: --from-bar N --to-bar M
```

Read the printed summary: note count, techniques found, and for scores the tempo and bars. If an ASCII tab parsed fewer notes than expected, check `references/song-format.md` (ASCII conventions) and fix the tab text rather than the JSON.

### Tab from images

When the tab arrives as pictures, read it into ASCII tab before step 1. Two ways to do that:
- **In chat**, read the images yourself with the Read tool and write `tab.txt`, following the ASCII conventions in `references/song-format.md`:
  - six lines `e| B| G| D| A| E|`;
  - simultaneous notes in the same column;
  - spacing that follows the rhythm (a 16th = 2 dashes after the note, an 8th = 4, a quarter = 8);
  - `b r h p / \ ~ <12> x (n)`;
  - a `PM---` line above the system;
  - repeats written out.

  Write out every bar and do not invent any.
- **Headless agent**: `node $SK/image2tab.mjs page1.png page2.png --out tab.txt [--model opus]`. It runs `claude -p` with only the Read tool, prints the note count and the agent's doubts, and checks the result with tab2json. It takes a few minutes per page and uses the person's Claude Code plan.
  - Measured on a rendered 14-bar solo: 147 of 151 notes on the right string and fret, and techniques matching 144 of 147.
  - Sonnet missed half the notes, so use the default model or Opus.

Then show the person the tab (or have them check it in the UI's Paste box) before syncing. A misread fret is cheaper to fix there than in the video.

### No tab? Generate one from the audio

`scripts/audio2tab.py` writes a draft tab straight from the recording, already timed, so you skip `tab2json` and `sync align`:

It needs `setup.sh --transcribe` once. The script puts model weights, stems and temp files under config.json `cacheDir` by itself.

```bash
PY=$(python3 -c "import json,os;print(json.load(open(os.path.expanduser('~/.claude/skills/guitar-tab-video/config.json'))).get('transcribePython',''))")
$PY $SK/audio2tab.py song.mp3 --out song.json --tab tab.txt --title "…" --section "Main Riff" [--from 125 --to 170] [--tuning auto|standard|dropd|dropcs|…] [--stem guitar.wav] [--part lead|all] [--separator demucs|roformer]
python3 $SK/sync.py report song.json --png sync.png      # then build as in step 3
```

What it does:
1. Demucs `htdemucs_6s` separates the guitar (`--separator roformer` uses BS-RoFormer-SW instead).
2. Basic Pitch transcribes the notes.
   - With `--part lead`, the default, it keeps only the lead line.
   - Use `--part all` for riffs and chord parts.
3. It detects the tuning from the lowest note played; a strong fifth above that note means a drop tuning.
4. A shortest-path search gives each note a string and fret that keeps the hand in position.
5. It guesses bends, vibrato, hammer-ons and pull-offs, and palm-muted chugs.

The outputs are `song.json` with times, plus `tab.txt`, a readable 16th-note grid.

**It is a draft.** Pitches and onsets are usually right on a clear guitar part. These need a guitarist's check:
- **Octaves:** a distorted low riff is often heard an octave up.
- **String choice.**
- **Techniques.**
- **Doubled or layered guitars,** which smear together.

**Lead vs rhythm.** Every separator gives one guitar stem with lead and rhythm guitar mixed together. Without a filter, the tab fills up with rhythm notes. `--part lead` removes most of them:
- it keeps the top note of each onset;
- it drops notes that start under a higher note that is still ringing;
- it drops the quietest quarter.

Measured on Timi Bhane's solo against its checked tab (pitch right, onset within 70 ms):

| Setup | Notes written (truth: 151) | Correct | F1 |
| --- | --- | --- | --- |
| all | 556 | 15% | 0.24 |
| lead | 161 | 38% | 0.40 |
| lead + roformer | 163 | 32% | 0.33 |

A centre/side stereo split did nothing on that mix, because its guitars sit near the centre. Single-note pitch tracking (pYIN) failed on the distorted lead.

Fully automatic lead tabs from a full mix are still a draft. Published end-to-end systems reach about 50–55% tab F1. When a real tab exists (Guitar Pro, a pasted text tab, or pictures of one), use it with `sync.py`; that path is far more accurate.

Show the person `tab.txt` and say what to check. The transcription environment (demucs, basic-pitch, torch) lives where `config.json` says; it is about 1 GB. Install it only on the person's chosen drive.

## 2. Sync to the audio

```bash
python3 $SK/sync.py align song.json --report sync.png [--from 125 --to 170] [--stem guitar.wav] [--quantize]
```

The mode is automatic:
- **score**: Guitar Pro/MusicXML. Fits offset and tempo, refits drift per phrase, then makes small local moves.
- **columns**: ASCII tab. Order only.
- **refine**: the notes already have `t`.

**Always look at `sync.png`** with the Read tool: a piano roll of the guitar's pitch energy with the note boxes on top, plus an onset strip. Good sync means the boxes sit on bright pitch traces and start on onset spikes. Also check the summary: `pitchMatch` above ~1.0 is good and below ~0.6 is suspect; `weak` lists notes with little evidence.

When it's off, fix it as described in `references/sync.md`. In short:
- Whole thing early or late: `sync.py shift song.json --by 0.12`.
- One stretch wrong: `--pin IDX=SEC` on a note or two you can place by ear or from the report, then re-align.
- Wrong place in a long song: give `--from/--to`.
- Dense mix: `--stem`.
- If the person knows the exact timing, they can provide note times directly.

Before building, tell the person how confident the sync is. Measured on a dense full-band mix:
- Guitar Pro / MusicXML: about 77% of notes within 50 ms and 95% within 100 ms.
- ASCII tab: about 45–50% within 50 ms, so plan a review pass with pins.

## 3. Build

```bash
node $SK/build.mjs song.json --out <proj>
```

The video also gets:
- the **comet**, a glowing ball with a short trail that hops from each note to the next one on the neck and lands as the note lights (repeated notes get an in-place hop; it fades out over rests);
- **animated bends**: on every note marked as a bend (`b` in ASCII, a bend in Guitar Pro), that string visibly bends on the neck and the note disc rides with it, then eases back on a release. A bend that isn't marked in the tab doesn't animate, so when a tab is read from images or generated, check that its bends are written (`9b11`, `9b11r9`, `(11)r9`). If the person hears a bend the tab is missing, add it to the tab and rebuild;
- an **audio fade-out**, always. The music fades out over the last `audioFadeOut` seconds (default 2), and the video runs `tail` seconds (default 2.5) past the last note so the fade sits under the ring-out. There is also a tiny 0.08 s fade-in, because clips usually start mid-song. Technique pills stay up at most `labelMax` (1.6) s;
- the **guitar text** (`style.guitarText`; the person's default comes from config.json), printed in gold on the body horn and the headstock. Use `""` for none.

To turn the comet off, use `"style": {"comet": false}`.

This writes `index.html` (audio + 4 scene hosts), `compositions/{backdrop,header,tab,neck}.html`, `assets/neck.svg`, and copies the audio and logo. The clip runs from `lead` (0.3 s, or 3.5 s with a count-in) before the first note to `hold` after the last note, clamped to the audio. Override with `clip: {start, end}` in song.json.

## 4. Check and look

```bash
cd <proj> && hf check --json
hf snapshot --at 0.5,<a busy moment>,<a bend>,<the end> --no-end   # then Read the contact sheet
```

Fix every error. These warnings come with this style and are expected:
- `outside_safe_zone` (the neck and tab use the full width)
- `line_unread` on fast runs (a 16th note is lit for ~0.2 s)
- `text_below_floor` on tab annotations such as "full", H/P and ghost numbers (they match the reference sizes)
- `composition_file_too_large` on neck.html for long tabs

A contrast error on a fret number means something sits behind it. Look at the frame before dismissing it.

In the snapshots, check:
- The gold tab chip is on the playhead exactly when the neck disc lights.
- Technique pills don't collide.
- The camera keeps the active note in frame.
- The count-in ends on the first note.

## 4b. Printable tab (PDF)

```bash
node $SK/tabpdf.mjs song.json --out "<title>-tab.pdf" [--bars-per-line auto|4] [--html preview.html]
```

This makes white A4 pages from the same timed notes the video uses:
- a title block with tuning and tempo;
- bars laid out on a 16th-note grid;
- H/P arcs, slides, bend arrows with amount, hold and release, vibrato, P.M. brackets, ties, ghost and dead notes, harmonics, taps;
- bar and page numbers.

Headless Chrome renders it. Tabs generated from audio carry a "draft" note. Make the PDF again after any timing fix (the UI does this automatically).

## 5. Preview and render

Follow the hyperframes work loop: run `hf preview --background` and give the person the link. Render (`hf render`) when they approve or ask for the file. The audio is the song itself from `clip.start`, so no other music or sound effects get added.

## Web UI (no chat needed)

`sh ~/.claude/skills/guitar-tab-video/ui/start.sh` starts the UI at http://localhost:4747. Videos are saved in `./tab-videos/<title>-<time>/` under the folder it was launched from; use `--out DIR` and `--port N` to change that. In the UI you:
- upload the audio, or paste a link (YouTube, SoundCloud…) with an optional from/to clip, which `yt-dlp` downloads (only that section, as mp3, into `<out>/_downloads/`);
- add a tab: a file, pasted text, **Read from images**, or **Generate from audio**. Read from images runs `image2tab.mjs` and drops the result into the Paste box for review, filling in title, artist and tuning when they are printed;
- add the logo, an artist silhouette (any photo; it is cut out automatically), the text on the guitar, the bouncing ball on/off, and an optional stem;
- press **Cook**, which runs the same pipeline (parse → sync → build → check → frames);
- review the sync picture and the frames;
- fix timing with shift buttons, part start/end, pins or snap-to-beat;
- write **Custom instructions**: free text applied on top of this skill, such as "red theme", "label the first note Intro" or "bigger bends". They can be for one video, or saved as the default for every new video (config.json `customPrompt`).
  - After each build (cook, re-run, timing shift), a headless Claude agent reads this SKILL.md and the references, then edits only that video's `song.json` (style keys, per-note labels) and `project/` files.
  - It can run exactly one command, the rebuild. It cannot edit the skill or the uploads.
  - Its summary shows on the video's page. config.json `customModel` picks its model.
  - In chat, treat custom instructions the same way: per-video changes go in `song.json` "style" and note fields first, and project edits come after the last rebuild;
- **Ask for changes** after a video cooks: a chat on the video's page.
  - Each message runs a Claude agent on that same project, in the same conversation, so it can follow up on earlier turns. The check and frames then run again.
  - Video-only changes are remembered (job `revisions`) and re-applied after every rebuild, together with the custom instructions.
  - With **Also change the skill** ticked (it ticks itself when the message says "skill"), the agent may also edit the skill: code, SKILL.md, references and README, but never config.json or .git. The general change then reaches every future video.
  - The skill is backed up into the video's `skill-backups/` first. The reply lists the changed skill files, and **Undo skill change** restores them and rebuilds the video.
  - Skill changes are not committed or pushed automatically. Review the diff, then commit;
- press **✏️ Edit & re-run** on any finished, failed or stopped video. It opens the same form already filled in. Change any setting or text, replace or remove files (files you don't replace are kept), then press Re-run to cook again in the same folder. The old MP4 stays until you render again;
- open the tab PDF (made on every Cook), open the live preview, and render the MP4.

Each video folder is a normal project: `song.json` plus `project/` (HyperFrames). If the person asks to fine-tune one of them in chat, work in that folder as described above.

## Adjusting the look

Put overrides in `song.json` under `"style": {…}` (keys are in `scripts/lib/geometry.mjs` `DEFAULT_STYLE`), then rebuild. Common ones:
- Colours: `gold`, `bg`, `cream`.
- `pxPerSecond`: tab scroll speed. Raise it for dense 32nd-note passages so chips don't overlap.
- `lookahead`: number of ghost rings.
- `cameraMinFret` / `cameraMaxFret`.
- `restFocusFret`.
- `neckAngle`.
- `watermark` (off by default), `watermarkOpacity`, `logoSize`.
- `guitarText`, `comet`, `cometMaxFlight`.
- Silhouette: `silhouetteOpacity`, `silhouetteCx`, `silhouetteTop`, `silhouetteHeight`.
- `titleSize`.

Per-note text on the neck pill: `"label": "slow bend"` on that note, or `"label": ""` to hide it. There is no count-in by default, and the video starts 0.3 s before the first note. For a "Riff starts in 3-2-1" pill, set `"countIn": {"text": "Riff starts in", "max": 4}` (the video then opens 3.5 s early). `"lead"` sets the lead-in in seconds.

## Files

- `scripts/tab2json.mjs`: tab → draft song.json (ASCII parser + alphaTab importer).
- `scripts/audio2tab.py`: audio → draft timed tab (demucs + basic-pitch; runs in the transcription venv from `config.json`).
- `scripts/tabpdf.mjs`: song.json → printable tab PDF (headless Chrome).
- `scripts/image2tab.mjs`: tab images → ASCII tab (a headless Claude Code agent with only the Read tool).
- `scripts/silhouette.py`: artist photo → trimmed transparent silhouette PNG.
- `scripts/sync.py`: align / report / shift (librosa: CQT pitch salience, onsets, beat-tracked 16th grid, dynamic programming).
- `scripts/build.mjs`: song.json → HyperFrames project. `scripts/lib/geometry.mjs` holds the style and neck geometry; `scripts/lib/neck-svg.mjs` draws the guitar.
- `references/style.md`: the measured style. `references/song-format.md`: the song.json schema and ASCII tab conventions. `references/sync.md`: how timing works, and how to verify and fix it.
- `examples/solo.txt`: a sample ASCII tab showing every supported technique.
- `ui/`: the local web UI (`start.sh`, `server.mjs`, `index.html`).
- `setup.sh`, `requirements.txt`, `requirements-transcribe.txt`, `config.example.json`, `scripts/lib/config.mjs`: install and per-person settings. `README.md` explains this for people installing the skill.
