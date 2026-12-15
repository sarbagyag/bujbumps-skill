#!/bin/sh
# Launch the Tab Video Kitchen UI. Videos are saved in ./tab-videos of the folder you run this from.
#   sh ~/.claude/skills/guitar-tab-video/ui/start.sh [--port 4747] [--out DIR]
HERE="$(cd "$(dirname "$0")" && pwd)"
[ -d "$HERE/../scripts/node_modules/@coderline" ] || (cd "$HERE/../scripts" && npm install --silent)
PORT=4747; prev=""; for a in "$@"; do [ "$prev" = "--port" ] && PORT="$a"; prev="$a"; done
( sleep 1.2; open "http://localhost:$PORT" 2>/dev/null ) &
exec node "$HERE/server.mjs" "$@"
