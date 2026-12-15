# guitar-tab-video

A Claude Code skill that turns a song and its guitar tab into a vertical (1080×1920) **tab tutorial video**. The video shows:
- a scrolling tab strip with a gold playhead;
- a diagonal fretboard where each note lights up as it's played, with labels for bends, hammer-ons, pull-offs, slides, vibrato and palm mutes;
- a glowing ball that hops from note to note;
- your logo (top left; a dark logo is tinted gold so it shows), an optional faded artist photo, and your handle printed on the guitar.

Everything is timed to the actual recording and rendered with HyperFrames. The video starts right at the first note; a "Solo starts in 3-2-1" count-in is optional.

You can use it two ways:
- **Chat:** ask Claude Code "make a guitar tab video for this song" and attach the audio and tab.
- **Web UI on your computer:** upload, press **Cook**, check the frames, then render the MP4.

## What it can take

| You have | It does |
| --- | --- |
| Audio (mp3/wav/m4a/flac), or a YouTube/SoundCloud link | Downloads just the part you need (yt-dlp) |
| A Guitar Pro (`.gp`, `.gp5`, `.gpx`) or MusicXML file | Best accuracy: rhythm comes from the file |
| A text tab (`e|--5h7--|` …) | Parses it and works out the timing from the audio |
| Pictures of a tab (screenshots, scans, phone photos) | A Claude agent reads them into a text tab for you to check |
| No tab at all | **Generate from audio**: Demucs (or BS-RoFormer) isolates the guitar, Basic Pitch transcribes it, and you get a draft tab. Pick **Solo / lead** to keep only the lead line, or **Riff / whole part** for chords and rhythm |

Every video also gets a printable **tab PDF**.

## Install

You need macOS or Linux with:
- [Claude Code](https://claude.com/claude-code);
- **Node.js 22+**;
- **Python 3.10+**;
- **ffmpeg**;
- **Google Chrome** (for the tab PDF).

1. **Install the HyperFrames skills** (this skill uses them to build and render):
   ```sh
   npx hyperframes skills update
   ```
   Afterwards `~/.claude/skills/hyperframes/` should exist. If yours is somewhere else, set `"hyperframesCli"` in `config.json` to its `scripts/plugin-cli.mjs`.

2. **Clone this repo into your Claude skills folder:**
   ```sh
   git clone git@github.com:sarbagyag/bujbumps-skill.git ~/.claude/skills/guitar-tab-video
   ```

3. **Run setup:**
   ```sh
   sh ~/.claude/skills/guitar-tab-video/setup.sh --handle @yourname
   ```
   It checks the tools above, installs the Node packages and the Python packages for timing (into a small venv if your Python doesn't have them), and writes your `config.json`.

   Options:
   - `--handle @yourname`: the text printed on the guitar. Leave it out for none.
   - `--transcribe`: also install **Generate from audio** (Demucs + Basic Pitch, plus `audio-separator` for the optional BS-RoFormer separator). That is about 1 GB. Model weights download on first use, about 670 MB more if you pick BS-RoFormer. It needs Python 3.10/3.11 or [uv](https://docs.astral.sh/uv/).
   - `--cache /path/on/a/big/disk`: where venvs, model weights and stems go. The default is `~/.cache/guitar-tab-video`.

   You can run it again any time; it keeps your settings.

Optional extras:
- **`yt-dlp`** (`brew install yt-dlp`): get audio from a link.
- **Claude Code CLI** on your PATH: "Read from images". It uses your own Claude plan and takes a few minutes per page.

## Use it

**Web UI:**
```sh
sh ~/.claude/skills/guitar-tab-video/ui/start.sh            # http://localhost:4747
sh ~/.claude/skills/guitar-tab-video/ui/start.sh --port 4800 --out ~/Videos/tabs
```
Videos are saved under `./tab-videos/` in the folder you start it from, or under `--out`.

1. Add the audio (file or link) and the tab (file, paste, images or generate).
2. Add a title and, optionally, a logo and an artist photo.
3. Press **Cook**.
4. Check the sync picture and frames, and nudge the timing if needed.
5. Press **Render MP4**.

**Custom instructions:** an optional box for anything extra, applied on top of the skill, for example *"red theme instead of gold, label the first note Intro"*. A Claude agent applies them after each build. It edits only that video's files and never the skill. It adds a minute or two and uses your Claude Code plan. Tick **Use these instructions for every new video** to keep them as your default.

**Ask for changes after it cooks:** each video's page has a chat. Type a change, for example *"make the bouncing ball blue"*. Claude edits that project, the check and frames run again, and the change is remembered for future rebuilds. Follow-ups continue the same conversation.

Tick **Also change the skill** (or just say "skill") and Claude also changes the skill itself, so every future video gets it. It backs the skill up first. The reply lists the changed files with an **Undo skill change** button. Nothing is committed or pushed for you, so review `git diff` in the skill folder, then commit and push when you're happy.

Changed your mind? Open any video and press **✏️ Edit & re-run**. You get the same form, already filled in. Change the text, settings or tab, or swap or remove files; anything you don't replace is kept. It cooks again in the same folder; render the MP4 again afterwards.

**In Claude Code:** just ask, e.g. *"make a tab video of this solo, audio is solo.mp3, tab is solo.gp5, logo.png is the band logo"*. The skill's `SKILL.md` tells Claude how to run everything.

## Your settings (`config.json`)

`config.json` lives in the skill folder and is **not committed**, because it holds your paths and your handle. `setup.sh` writes it; `config.example.json` shows every key.

```json
{
  "style": { "guitarText": "@yourname" },
  "cacheDir": "~/.cache/guitar-tab-video",
  "transcribePython": "~/.cache/guitar-tab-video/venv-tabs/bin/python",
  "customPrompt": "",
  "customModel": ""
}
```

`style` holds your default look. Any key from `scripts/lib/geometry.mjs` works, for example:
- `"comet": false`;
- `"silhouetteOpacity": 0.5`;
- `"logoSize": 190`;
- `"logoTint": "none"` (keep a dark logo's own colours);
- `"countIn": {"text": "Solo starts in"}` is set per song in `song.json`, not here.

A song's own `"style"` in its `song.json` overrides this.

## How it works

```
tab ──tab2json──▶ song.json ──sync.py (librosa)──▶ timed song.json ──build.mjs──▶ HyperFrames project ──render──▶ mp4
audio ──audio2tab.py (Demucs/RoFormer + Basic Pitch + lead filter)──▶ timed song.json ┘                                   └──tabpdf──▶ pdf
images ──image2tab.mjs (claude -p)──▶ text tab ┘
```

- `scripts/`: the pipeline.
  - `tab2json.mjs`, `sync.py`, `build.mjs`, `audio2tab.py`, `image2tab.mjs`, `tabpdf.mjs`, `silhouette.py`.
  - `lib/`: style, geometry, the guitar drawing and config.
- `ui/`: the local web app. It's plain Node with no dependencies and only listens on 127.0.0.1.
- `references/`: the measured style, the `song.json` format and ASCII tab conventions, and how timing works.
- `SKILL.md`: the instructions Claude follows.

## Notes

- Timing accuracy is best with Guitar Pro/MusicXML or an isolated guitar stem. With a plain text tab, check the sync picture.
- Generated and image-read tabs are **drafts**. Check octaves, fingering and techniques by ear before publishing.
- **Generate from audio and lead vs. rhythm.** Every separator gives one guitar stem with the lead and rhythm guitars together. **Solo / lead** mode keeps the top single-note line. On a test solo over rhythm guitar (151 notes) it:
  - cut the notes written from 556 to 161;
  - raised the share that were right from 15% to 38% (F1 0.24 → 0.40).

  BS-RoFormer didn't beat Demucs on that song, but try it on yours. Research systems reach about 50–55% on full mixes. When a real tab exists, use it: that path is far more accurate.
- Reading tabs from images scored 147 of 151 notes right on a clean tab sheet. It is slower (minutes per page) and uses your Claude plan.
- Only use audio, photos and logos you have the rights to.
