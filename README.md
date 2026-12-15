# guitar-tab-video

A Claude Code skill that turns a song and its guitar tab into a vertical (1080×1920) **tab tutorial video**. The video shows:
- a scrolling tab strip with a gold playhead;
- a diagonal fretboard where each note lights up as it's played, with labels for bends, hammer-ons, pull-offs, slides, vibrato and palm mutes;
- a glowing ball that hops from note to note;
- your logo, an optional faded artist photo, and your handle printed on the guitar.

Everything is timed to the actual recording and rendered with HyperFrames.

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
| No tab at all | **Generate from audio**: Demucs isolates the guitar, Basic Pitch transcribes it, and you get a draft tab |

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
   git clone <this-repo-url> ~/.claude/skills/guitar-tab-video
   ```

3. **Run setup:**
   ```sh
   sh ~/.claude/skills/guitar-tab-video/setup.sh --handle @yourname
   ```
   It checks the tools above, installs the Node packages and the Python packages for timing (into a small venv if your Python doesn't have them), and writes your `config.json`.

   Options:
   - `--handle @yourname`: the text printed on the guitar. Leave it out for none.
   - `--transcribe`: also install **Generate from audio** (Demucs + Basic Pitch). That is about 1 GB, plus model weights on first use, and needs Python 3.10/3.11 or [uv](https://docs.astral.sh/uv/).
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

**In Claude Code:** just ask, e.g. *"make a tab video of this solo, audio is solo.mp3, tab is solo.gp5, logo.png is the band logo"*. The skill's `SKILL.md` tells Claude how to run everything.

## Your settings (`config.json`)

`config.json` lives in the skill folder and is **not committed**, because it holds your paths and your handle. `setup.sh` writes it; `config.example.json` shows every key.

```json
{
  "style": { "guitarText": "@yourname" },
  "cacheDir": "~/.cache/guitar-tab-video",
  "transcribePython": "~/.cache/guitar-tab-video/venv-tabs/bin/python"
}
```

`style` holds your default look. Any key from `scripts/lib/geometry.mjs` works, for example:
- `"comet": false`;
- `"silhouetteOpacity": 0.5`;
- `"logoSize": 190`.

A song's own `"style"` in its `song.json` overrides this.

## How it works

```
tab ──tab2json──▶ song.json ──sync.py (librosa)──▶ timed song.json ──build.mjs──▶ HyperFrames project ──render──▶ mp4
audio ──audio2tab.py (Demucs + Basic Pitch)──────▶ timed song.json ┘                                   └──tabpdf──▶ pdf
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
- Only use audio, photos and logos you have the rights to.
