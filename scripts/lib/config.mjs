// Per-person settings for the guitar-tab-video skill, read from <skill>/config.json (not in git;
// copy config.example.json, or let setup.sh write it). Everything has a sensible default, so the
// file is optional.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const SKILL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const expand = (p) => (typeof p === "string" && p.startsWith("~") ? path.join(os.homedir(), p.slice(1)) : p);

export function loadConfig() {
  let c = {};
  try {
    c = JSON.parse(fs.readFileSync(path.join(SKILL_DIR, "config.json"), "utf8"));
  } catch {}
  return {
    // python of the optional audio-to-tab venv (demucs + basic-pitch); see setup.sh --transcribe
    transcribePython: expand(process.env.TRANSCRIBE_PYTHON || c.transcribePython || ""),
    // where model weights, stems and temp files go (default: ~/.cache/guitar-tab-video)
    cacheDir: expand(process.env.TRANSCRIBE_CACHE || c.cacheDir || path.join(os.homedir(), ".cache/guitar-tab-video")),
    // the HyperFrames CLI launcher (from the hyperframes skill)
    hyperframesCli: expand(process.env.HYPERFRAMES_CLI || c.hyperframesCli || path.join(os.homedir(), ".claude/skills/hyperframes/scripts/plugin-cli.mjs")),
    python: process.env.PYTHON || c.python || "python3",
    claude: process.env.CLAUDE_BIN || c.claude || "claude",
    ytdlp: process.env.YTDLP || c.ytdlp || "yt-dlp",
    // your default look, e.g. {"guitarText": "@yourhandle"}; song.json "style" still wins
    style: c.style || {},
    // custom instructions applied on top of the skill to every new video (UI: "Use for every new video")
    customPrompt: c.customPrompt || "",
    // model for the custom-instructions agent; empty = Claude Code's default
    customModel: c.customModel || "",
  };
}
