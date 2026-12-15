#!/bin/sh
# Set up the guitar-tab-video skill on this machine.
#
#   sh setup.sh                          check tools, install the Node + Python parts, write config.json
#   sh setup.sh --transcribe             also install "Generate from audio" (Demucs + Basic Pitch, ~1 GB)
#   sh setup.sh --cache /big/disk/dir    put model weights, stems and venvs there (default ~/.cache/guitar-tab-video)
#   sh setup.sh --handle @yourname       text printed on the guitar in every video
#
# Safe to run again: it keeps what is already in config.json and only fills in what is missing.
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"
CONFIG="$HERE/config.json"

TRANSCRIBE=0
CACHE=""
HANDLE=""
while [ $# -gt 0 ]; do
  case "$1" in
    --transcribe) TRANSCRIBE=1 ;;
    --cache) CACHE="$2"; shift ;;
    --handle) HANDLE="$2"; shift ;;
    -h|--help) sed -n 2,9p "$0"; exit 0 ;;
    *) echo "unknown option: $1"; exit 1 ;;
  esac
  shift
done

ok()   { printf '  \033[32m✓\033[0m %s\n' "$1"; }
warn() { printf '  \033[33m!\033[0m %s\n' "$1"; }
bad()  { printf '  \033[31m✗\033[0m %s\n' "$1"; MISSING=1; }
MISSING=0

# read / write config.json with node (required anyway)
cfg_get() { node -e 'try{const c=require(process.argv[1]);const v=process.argv[2].split(".").reduce((o,k)=>o&&o[k],c);if(v!=null)process.stdout.write(String(v))}catch{}' "$CONFIG" "$1"; }
cfg_set() { node -e '
const fs=require("fs"),[f,k,v]=process.argv.slice(1);let c={};try{c=JSON.parse(fs.readFileSync(f,"utf8"))}catch{}
const ks=k.split(".");let o=c;for(const x of ks.slice(0,-1))o=o[x]=o[x]||{};o[ks.at(-1)]=v;
fs.writeFileSync(f,JSON.stringify(c,null,2)+"\n")' "$CONFIG" "$1" "$2"; }

echo "guitar-tab-video setup"
echo

echo "Required"
if command -v node >/dev/null 2>&1; then
  NV=$(node -p 'process.versions.node.split(".")[0]')
  if [ "$NV" -ge 22 ]; then ok "Node $(node -v)"; else bad "Node $(node -v): version 22 or newer is needed"; fi
else
  bad "Node.js 22+ (https://nodejs.org)"; echo; echo "Install Node first, then run this again."; exit 1
fi
[ -n "$CACHE" ] || CACHE="$(cfg_get cacheDir)"
[ -n "$CACHE" ] || CACHE="$HOME/.cache/guitar-tab-video"
CACHE=$(eval echo "$CACHE")
mkdir -p "$CACHE/tmp"
cfg_set cacheDir "$CACHE"
ok "cache folder: $CACHE"

HFCLI="$(cfg_get hyperframesCli)"; HFCLI=$(eval echo "${HFCLI:-$HOME/.claude/skills/hyperframes/scripts/plugin-cli.mjs}")
if [ -f "$HFCLI" ]; then ok "HyperFrames skill"; else bad "HyperFrames skill not found at $HFCLI (install it: npx hyperframes skills update)"; fi
if command -v ffmpeg >/dev/null 2>&1; then ok "ffmpeg"; else bad "ffmpeg (macOS: brew install ffmpeg)"; fi
CHROME=""
for c in "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" "/Applications/Chromium.app/Contents/MacOS/Chromium" \
         /usr/bin/google-chrome /usr/bin/chromium /usr/bin/chromium-browser; do [ -x "$c" ] && CHROME="$c" && break; done
if [ -n "$CHROME" ]; then ok "Chrome (tab PDFs)"; else warn "Google Chrome not found: tab PDFs will be skipped"; fi

echo "  … installing the tab reader (npm)"
(cd "$HERE/scripts" && npm install --silent --no-fund --no-audit) && ok "Node packages (alphaTab)"

# Python for note timing: use python3 if it already has the packages, else make a small venv
PY="$(cfg_get python)"; PY="${PY:-python3}"
if ! command -v "$PY" >/dev/null 2>&1 && [ ! -x "$PY" ]; then
  bad "Python 3.10+ (https://www.python.org)"
elif "$PY" -c "import numpy, scipy, librosa, soundfile, PIL" >/dev/null 2>&1; then
  ok "Python packages ($PY)"
else
  echo "  … installing librosa, numpy, scipy, soundfile, Pillow into $CACHE/venv-core"
  python3 -m venv "$CACHE/venv-core"
  "$CACHE/venv-core/bin/python" -m pip install -q --upgrade pip
  "$CACHE/venv-core/bin/python" -m pip install -q -r "$HERE/requirements.txt"
  cfg_set python "$CACHE/venv-core/bin/python"
  ok "Python packages ($CACHE/venv-core)"
fi

echo
echo "Optional"
if command -v yt-dlp >/dev/null 2>&1; then ok "yt-dlp (audio from links)"; else warn "yt-dlp not found: 'get audio from a link' won't work (brew install yt-dlp)"; fi
if command -v claude >/dev/null 2>&1; then ok "Claude Code CLI (read tabs from images)"; else warn "claude CLI not found: 'Read from images' won't work"; fi

TPY="$(cfg_get transcribePython)"
if [ "$TRANSCRIBE" = 1 ] && { [ -z "$TPY" ] || [ ! -x "$TPY" ]; }; then
  VENV="$CACHE/venv-tabs"
  echo "  … installing Demucs + Basic Pitch into $VENV (about 1 GB; weights download on first use)"
  if command -v uv >/dev/null 2>&1; then
    uv venv -q --python 3.11 "$VENV"
    uv pip install -q --python "$VENV/bin/python" -r "$HERE/requirements-transcribe.txt"
  else
    P311=""
    for p in python3.11 python3.10; do command -v $p >/dev/null 2>&1 && P311=$p && break; done
    if [ -z "$P311" ]; then
      bad "Generate from audio needs Python 3.10 or 3.11 (or uv: https://docs.astral.sh/uv/)"; P311=""
    else
      $P311 -m venv "$VENV"
      "$VENV/bin/python" -m pip install -q --upgrade pip
      "$VENV/bin/python" -m pip install -q -r "$HERE/requirements-transcribe.txt"
    fi
  fi
  if [ -x "$VENV/bin/python" ] && "$VENV/bin/python" -c "import demucs, basic_pitch" >/dev/null 2>&1; then
    cfg_set transcribePython "$VENV/bin/python"
    TPY="$VENV/bin/python"
  fi
fi
if [ -n "$TPY" ] && [ -x "$TPY" ]; then ok "Generate from audio ($TPY)"
else warn "Generate from audio not installed (run: sh setup.sh --transcribe)"; fi

[ -n "$HANDLE" ] && cfg_set style.guitarText "$HANDLE"
G="$(cfg_get style.guitarText)"
if [ -n "$G" ]; then ok "text on the guitar: $G"; else warn "no text on the guitar (set one with: sh setup.sh --handle @yourname)"; fi

echo
if [ "$MISSING" = 1 ]; then
  echo "Some required pieces are missing (✗ above). Install them and run this again."
  exit 1
fi
echo "Ready. Start the UI with:  sh $HERE/ui/start.sh"
echo "Or ask Claude Code: \"make a guitar tab video for this song\"."
