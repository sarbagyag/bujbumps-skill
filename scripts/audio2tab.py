#!/usr/bin/env python3
"""Draft a guitar tab straight from a recording: no tab file needed.

    <venv>/bin/python audio2tab.py song.mp3 --out song.json [--tab tab.txt] [--title ..] [--artist ..]
        [--section ..] [--logo logo.png] [--from SEC --to SEC] [--stem guitar.wav] [--tuning auto|standard|dropd|...]
        [--work DIR] [--max-fret 22] [--min-amp 0.3] [--part lead|all] [--separator demucs|roformer]

Pipeline:
  1. Demucs (htdemucs_6s, default) or BS-RoFormer-SW (--separator roformer) pulls the guitar out of the
     mix (skipped with --stem). Both give ONE guitar stem with lead and rhythm together.
  2. Basic Pitch (Spotify) transcribes the stem into notes with times, pitches and pitch bends.
  2b. --part lead (default) keeps only the lead line: the top note of each onset, no note that starts
     under a higher note still ringing, and not the quietest quarter. Measured on a solo over rhythm
     guitar: F1 0.24 -> 0.39, with 4x fewer wrong notes. --part all keeps everything (riffs, chords).
  3. The tuning is detected from the lowest notes played (or forced with --tuning).
  4. Every chord/note gets strings and frets by a shortest-path search that keeps the hand in one
     position, prefers small stretches and repeats a pitch on the same string.
  5. Bends, vibrato, hammer-ons/pull-offs and palm-muted chugs are guessed from the pitch curves and timing.

Writes a timed song.json (notes already carry `t`, so sync.py is not needed; `sync.py report` still
draws the check picture) and a readable ASCII tab on a 16th-note grid.

This is a DRAFT. Automatic transcription gets most pitches and onsets right on a clean guitar part, but
octaves, string choice and techniques need a guitarist's eye. Heavy distortion, doubled guitars and
dense mixes make it worse.

Needs the transcription venv (demucs, basic-pitch): see SKILL.md. Caches and model weights are kept
wherever TORCH_HOME / HF_HOME / XDG_CACHE_HOME point (set them before running).
"""
import argparse
import json
import math
import os
import subprocess
import sys
from itertools import permutations

import numpy as np

NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
# string 1 (high) .. 6 (low)
TUNINGS = {
    "standard": [64, 59, 55, 50, 45, 40],
    "dropd": [64, 59, 55, 50, 45, 38],
    "halfdown": [63, 58, 54, 49, 44, 39],
    "dropcs": [63, 58, 54, 49, 44, 37],
    "wholedown": [62, 57, 53, 48, 43, 38],
    "dropc": [62, 57, 53, 48, 43, 36],
    "csstandard": [61, 56, 52, 47, 42, 37],
    "dropb": [61, 56, 52, 47, 42, 35],
    "cstandard": [60, 55, 51, 46, 41, 36],
}
TUNING_LABEL = {
    "standard": "Standard (E)", "dropd": "Drop D", "halfdown": "Half-step down (Eb)", "dropcs": "Drop C#",
    "wholedown": "Whole-step down (D)", "dropc": "Drop C", "csstandard": "C# standard", "dropb": "Drop B", "cstandard": "C standard",
}


def name(m):
    return f"{NAMES[m % 12]}{m // 12 - 1}"


def log(*a):
    print(*a, file=sys.stderr, flush=True)


# ---------------------------------------------------------------- 1. separation
def separate(audio, work, t0, t1, separator="demucs"):
    """Guitar stem via Demucs htdemucs_6s or BS-RoFormer-SW. Cuts the [t0, t1] window first so long songs stay quick."""
    os.makedirs(work, exist_ok=True)
    src = audio
    if t0 or t1:
        src = os.path.join(work, "window.wav")
        cmd = ["ffmpeg", "-v", "error", "-y", "-ss", str(t0 or 0), "-i", audio]
        if t1:
            cmd += ["-t", str(t1 - (t0 or 0))]
        subprocess.run(cmd + ["-ac", "2", "-ar", "44100", src], check=True)
    base = os.path.splitext(os.path.basename(src))[0]
    if separator == "roformer":
        return separate_roformer(src, work, base)
    stem = os.path.join(work, "stems", "htdemucs_6s", base, "guitar.wav")
    if os.path.exists(stem) and os.path.getmtime(stem) > os.path.getmtime(src):
        log("guitar stem: cached")
        return stem
    import torch

    dev = "mps" if torch.backends.mps.is_available() else ("cuda" if torch.cuda.is_available() else "cpu")
    log(f"separating guitar (demucs htdemucs_6s on {dev})…")
    subprocess.run([sys.executable, "-m", "demucs", "-n", "htdemucs_6s", "--two-stems", "guitar", "-d", dev,
                    "-o", os.path.join(work, "stems"), src], check=True, stdout=subprocess.DEVNULL)
    return stem


def separate_roformer(src, work, base):
    """BS-RoFormer-SW (6 stems, by jarredou) through the audio-separator package; weights (~670 MB) are kept
    in <cacheDir>/audio-separator-models."""
    out = os.path.join(work, "stems", "bs-roformer-sw", base)
    have = [f for f in (os.listdir(out) if os.path.isdir(out) else []) if "(guitar)" in f.lower()]
    if have and os.path.getmtime(os.path.join(out, have[0])) > os.path.getmtime(src):
        log("guitar stem: cached")
        return os.path.join(out, have[0])
    os.makedirs(out, exist_ok=True)
    models = os.path.join(os.environ.get("XDG_CACHE_HOME", os.path.expanduser("~/.cache")), "audio-separator-models")
    exe = os.path.join(os.path.dirname(sys.executable), "audio-separator")
    log("separating guitar (BS-RoFormer-SW)…")
    r = subprocess.run([exe, src, "-m", "BS-Roformer-SW.ckpt", "--model_file_dir", models, "--output_dir", out,
                        "--output_format", "WAV", "--single_stem", "Guitar"], capture_output=True, text=True)
    have = [f for f in os.listdir(out) if "(guitar)" in f.lower()]
    if r.returncode or not have:
        raise SystemExit(f"BS-RoFormer separation failed: {(r.stderr or r.stdout)[-600:]}")
    return os.path.join(out, have[0])


def lead_only(notes, onset_tol=0.035, margin=0.03, drop_quietest=25):
    """Keep the lead line of a guitar stem that also holds rhythm guitar (see the module docstring)."""
    if not notes:
        return notes
    notes = sorted(notes, key=lambda n: n["t"])
    top, cur = [], []
    for n in notes + [None]:
        if n is not None and cur and n["t"] - cur[0]["t"] <= onset_tol:
            cur.append(n)
            continue
        if cur:
            top.append(max(cur, key=lambda m: m["p"]))
        cur = [n] if n is not None else []
    keep = [n for n in top if not any(m is not n and m["p"] > n["p"] and m["t"] < n["t"] - margin and m["e"] > n["t"] + margin for m in top)]
    if len(keep) > 8:
        amps = sorted(n["a"] for n in keep)
        th = amps[int(len(amps) * drop_quietest / 100)]
        keep = [n for n in keep if n["a"] >= th]
    return keep


# ---------------------------------------------------------------- 2. transcription
def transcribe(stem, min_hz=50.0, max_hz=1500.0):
    import contextlib
    import io

    from basic_pitch import ICASSP_2022_MODEL_PATH
    from basic_pitch.inference import predict

    log("transcribing (basic pitch)…")
    with contextlib.redirect_stdout(io.StringIO()):  # basic-pitch prints array shapes
        out, _, events = predict(stem, ICASSP_2022_MODEL_PATH, onset_threshold=0.5, frame_threshold=0.3,
                                 minimum_note_length=58, minimum_frequency=min_hz, maximum_frequency=max_hz,
                                 multiple_pitch_bends=False, melodia_trick=True)
    notes = []
    for st, en, p, amp, bends in events:
        notes.append({"t": float(st), "e": float(en), "p": int(p), "a": float(amp), "bends": [float(b) for b in (bends or [])]})
    notes.sort(key=lambda n: (n["t"], n["p"]))
    frames = out["note"]  # (frames, 88) from A0
    return notes, frames


# ---------------------------------------------------------------- 3. tuning
def detect_tuning(notes, frames):
    """Lowest pitch that is really played decides the tuning; a strong fifth above it means a drop tuning."""
    if not notes:
        return "standard"
    energy = frames.mean(axis=0)  # per pitch, from A0 (21)
    floor = float(np.median(energy[40 - 21:60 - 21]))

    def played(p):
        k = sum(1 for n in notes if n["p"] == p)
        return k >= max(3, 0.03 * len(notes)) or (energy[p - 21] > 1.6 * floor and k >= 2)

    low = min((n["p"] for n in notes if played(n["p"])), default=40)
    if low >= 40:
        return "standard"
    fifth = sum(1 for n in notes if n["p"] == low + 7)
    fourth_up = sum(1 for n in notes if n["p"] == low + 5)
    cands = [k for k, v in TUNINGS.items() if v[5] == low]
    if not cands:  # lower than any preset: pick the closest one at or below
        cands = [min(TUNINGS, key=lambda k: abs(TUNINGS[k][5] - low))]
    if len(cands) == 1:
        return cands[0]
    drop = [k for k in cands if k.startswith("drop")]
    std = [k for k in cands if not k.startswith("drop")]
    if drop and (fifth >= fourth_up or not std):
        return drop[0]
    return std[0] if std else cands[0]


# ---------------------------------------------------------------- 4. clean-up
def clean(notes, min_amp):
    """Drop weak ghosts and overtones (an octave / twelfth above a much stronger note at the same time)."""
    keep = []
    for n in notes:
        if n["a"] < min_amp * 0.75:
            continue
        over = False
        for m in notes:
            # a stronger lower note sounding when this one starts, at a harmonic interval above it
            if m is n or not (m["t"] - 0.04 <= n["t"] <= m["e"] - 0.02):
                continue
            if n["p"] - m["p"] in (12, 19, 24, 28, 31, 36) and m["a"] >= 1.3 * n["a"]:
                over = True
                break
        if not over:
            keep.append(n)
    # merge same-pitch fragments that touch (a held note split in two)
    keep.sort(key=lambda n: (n["p"], n["t"]))
    merged = []
    for n in keep:
        if merged and merged[-1]["p"] == n["p"] and n["t"] - merged[-1]["e"] < 0.012 and n["a"] < 0.6 * merged[-1]["a"]:
            merged[-1]["e"] = max(merged[-1]["e"], n["e"])
            merged[-1]["bends"] += n["bends"]
            continue
        merged.append(n)
    merged.sort(key=lambda n: (n["t"], n["p"]))
    return merged


def group(notes, tol=0.035):
    groups = []
    for n in notes:
        if groups and n["t"] - groups[-1][0]["t"] <= tol:
            if all(m["p"] != n["p"] for m in groups[-1]):
                groups[-1].append(n)
        else:
            groups.append([n])
    for g in groups:  # at most 6 notes, keep the strongest
        g.sort(key=lambda n: -n["a"])
        del g[6:]
        g.sort(key=lambda n: -n["p"])
    return groups


# ---------------------------------------------------------------- 5. fingering
def candidates(pitches, tuning, max_fret):
    """All ways to put these pitches on distinct strings within a playable stretch."""
    opts = []
    for p in pitches:
        o = [(s, p - tuning[s]) for s in range(6) if 0 <= p - tuning[s] <= max_fret]
        if not o:
            return []
        opts.append(o)
    out = []

    def rec(i, used, cur):
        if len(out) > 400:
            return
        if i == len(opts):
            fr = [f for _, f in cur if f > 0]
            if fr and max(fr) - min(fr) > 4:
                return
            out.append(list(cur))
            return
        for s, f in opts[i]:
            if s in used:
                continue
            cur.append((s, f))
            used.add(s)
            rec(i + 1, used, cur)
            used.discard(s)
            cur.pop()

    rec(0, set(), [])
    return out


def position(c):
    fr = [f for _, f in c if f > 0]
    return (sum(fr) / len(fr)) if fr else None


def inner_cost(c):
    fr = [f for _, f in c if f > 0]
    span = (max(fr) - min(fr)) if fr else 0
    cost = 0.35 * span
    for s, f in c:
        if f > 12:
            cost += 0.06 * (f - 12)
        if f == 0:
            cost -= 0.15
    if len(c) > 1:  # chords: strings should be adjacent-ish
        ss = sorted(s for s, _ in c)
        cost += 0.25 * sum(max(0, b - a - 1) for a, b in zip(ss, ss[1:]))
    return cost


def move_cost(a, b, gap):
    pa, pb = position(a), position(b)
    w = 1.0 / (1.0 + 2.0 * max(0.0, gap))
    cost = 0.0
    if pa is not None and pb is not None:
        d = abs(pa - pb)
        cost += w * (0.55 * d + (0.8 if d > 4 else 0.0))
    if len(a) == 1 and len(b) == 1:
        (sa, fa), (sb, fb) = a[0], b[0]
        if fa == fb and sa == sb:  # repeated note stays on its string
            cost -= 0.1
        if abs(sa - sb) > 1:
            cost += 0.25 * (abs(sa - sb) - 1)
    return cost


def finger(groups, tuning, max_fret):
    C = [candidates([n["p"] for n in g], tuning, max_fret) for g in groups]
    # pitches that cannot be placed (out of range) are dropped from their group
    for i, g in enumerate(groups):
        if not C[i]:
            g[:] = [n for n in g if any(0 <= n["p"] - tuning[s] <= max_fret for s in range(6))]
            C[i] = candidates([n["p"] for n in g], tuning, max_fret) if g else []
    idx = [i for i in range(len(groups)) if C[i]]
    if not idx:
        return []
    prev_cost = [inner_cost(c) for c in C[idx[0]]]
    back = []
    for k in range(1, len(idx)):
        i0, i1 = idx[k - 1], idx[k]
        gap = groups[i1][0]["t"] - max(n["e"] for n in groups[i0])
        cur, arg = [], []
        for c in C[i1]:
            best, bj = 1e18, 0
            for j, pc in enumerate(C[i0]):
                v = prev_cost[j] + move_cost(pc, c, gap)
                if v < best:
                    best, bj = v, j
            cur.append(best + inner_cost(c))
            arg.append(bj)
        prev_cost = cur
        back.append(arg)
    j = int(np.argmin(prev_cost))
    choice = [None] * len(idx)
    for k in range(len(idx) - 1, -1, -1):
        choice[k] = C[idx[k]][j]
        if k:
            j = back[k - 1][j]
    return [(groups[i], choice[k]) for k, i in enumerate(idx)]


# ---------------------------------------------------------------- 6. techniques
def techniques(placed, tuning):
    out = []
    last_on_string = {}
    for g, c in placed:
        for n, (s, f) in zip(g, c):
            note = {"t": round(n["t"], 3), "s": s + 1, "f": int(f), "_a": n["a"], "_e": n["e"]}
            b = np.array(n["bends"]) if n["bends"] else np.zeros(0)
            dur = n["e"] - n["t"]
            if len(g) == 1 and len(b) >= 6 and f >= 2 and dur >= 0.18:  # no bends on open strings or blips
                base = float(np.median(b[: max(2, len(b) // 6)]))
                rise = float(b.max() - base) / 3.0  # basic-pitch bend bins are 1/3 semitone
                if rise >= 0.8:
                    note["bend"] = 0.5 if rise < 1.5 else (1 if rise < 2.6 else 1.5)
                    peak = int(np.argmax(b))
                    if peak < len(b) * 0.7 and (b[-1] - base) / 3.0 < rise * 0.4:
                        note["release"] = 1
                elif dur > 0.35:
                    d = np.diff(np.sign(b - b.mean()))
                    if np.count_nonzero(d) >= 4 and b.std() >= 0.45:
                        note["vib"] = 1
            prev = last_on_string.get(s)
            if prev is not None and len(g) == 1 and prev["f"] != f and 0 < note["t"] - prev["t"] < 0.16 \
                    and prev["_e"] >= note["t"] - 0.03 and n["a"] < 0.8 * prev["_a"] and abs(prev["f"] - f) <= 5:
                note["h" if f > prev["f"] else "p"] = 1
            last_on_string[s] = note
            out.append(note)
    # double detections: two onsets on one string closer than a 32nd at 200 BPM can't both be picked
    kept, last = [], {}
    for n in out:
        q = last.get(n["s"])
        if q is not None and n["t"] - q["t"] < 0.075:
            if n["_a"] > q["_a"]:
                kept[kept.index(q)] = n
                last[n["s"]] = n
            continue
        kept.append(n)
        last[n["s"]] = n
    out = kept
    # palm-muted chugs: runs of >= 3 short repeated notes on the two lowest strings
    runs, cur = [], []
    for n in out:
        if n["s"] >= 5 and n["_e"] - n["t"] < 0.24 and (not cur or (n["s"], n["f"]) == (cur[-1]["s"], cur[-1]["f"])):
            cur.append(n)
        elif n["s"] >= 5 and n["_e"] - n["t"] < 0.24:
            if len(cur) >= 3:
                runs.append(cur)
            cur = [n]
        else:
            if len(cur) >= 3:
                runs.append(cur)
            cur = []
    if len(cur) >= 3:
        runs.append(cur)
    for r in runs:
        for n in r:
            n["pm"] = 1
    for n in out:
        n.pop("_a")
        n.pop("_e")
    return out


# ---------------------------------------------------------------- 7. grid + ASCII tab
def beat_grid(audio, t0, t1, notes):
    import librosa

    y, sr = librosa.load(audio, sr=22050, mono=True, offset=t0 or 0, duration=(t1 - (t0 or 0)) if t1 else None)
    tempo, beats = librosa.beat.beat_track(y=y, sr=sr, units="time")
    tempo = float(np.atleast_1d(tempo)[0])
    beats = beats + (t0 or 0)
    if len(beats) < 4:
        per = 60.0 / (tempo or 120.0)
        beats = np.arange(notes[0]["t"], notes[-1]["t"] + per * 4, per)
    per = float(np.median(np.diff(beats)))
    # downbeat: the beat nearest the first note, then whole bars of 4 beats
    first = notes[0]["t"] if notes else beats[0]
    b0 = float(beats[int(np.argmin(np.abs(beats - first)))])
    while b0 - per * 4 > (t0 or 0) - per * 0.5 and b0 > first:
        b0 -= per * 4
    return tempo, per, b0


def ascii_tab(notes, tuning, per, b0, bars_per_line=4, cell=3):
    step = per / 4  # 16th
    last = max(n["t"] for n in notes) if notes else b0
    nbars = int(math.ceil((last - b0) / (16 * step) + 1e-6)) or 1
    cols = nbars * 16
    grid = [[None] * cols for _ in range(6)]
    pmcol = [False] * cols
    for n in notes:
        k = int(round((n["t"] - b0) / step))
        if not 0 <= k < cols:
            continue
        tok = str(n["f"])
        if n.get("h"):
            tok = "h" + tok
        elif n.get("p"):
            tok = "p" + tok
        if n.get("bend"):
            tok += "b" + str(n["f"] + int(round(n["bend"] * 2)))
            if n.get("release"):
                tok += "r" + str(n["f"])
        if n.get("vib"):
            tok += "~"
        if grid[n["s"] - 1][k] is None:
            grid[n["s"] - 1][k] = tok
        if n.get("pm"):
            pmcol[k] = True
    lab = [NAMES[m % 12] for m in tuning]
    lab[0] = lab[0].lower()
    w = max(len(x) for x in lab)
    lines = []
    for b in range(0, nbars, bars_per_line):
        c0, c1 = b * 16, min(cols, (b + bars_per_line) * 16)
        rows = [""] * 6
        pm = ""
        for c in range(c0, c1):
            if c % 16 == 0:
                rows = [r + "|" for r in rows]
                pm += " "
            width = max([cell] + [len(grid[s][c]) + 1 for s in range(6) if grid[s][c]])
            for s in range(6):
                t = grid[s][c] or ""
                rows[s] += t + "-" * (width - len(t))
            pm += ("PM" + "-" * (width - 2)) if pmcol[c] and (c == c0 or not pmcol[c - 1]) else ("-" * width if pmcol[c] else " " * width)
        rows = [r + "|" for r in rows]
        if pm.strip():
            lines.append(" " * (w + 0) + pm.rstrip())
        for s in range(6):
            lines.append(f"{lab[s]:<{w}}{rows[s]}")
        lines.append("")
    return "\n".join(lines)


# ---------------------------------------------------------------- main
def use_cache_from_config():
    """Model weights, stems and temp files go to config.json "cacheDir" (default ~/.cache/guitar-tab-video),
    unless the caller already set the env vars."""
    cfg = {}
    try:
        with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "config.json")) as fh:
            cfg = json.load(fh)
    except (OSError, ValueError):
        pass
    c = os.path.expanduser(os.environ.get("TRANSCRIBE_CACHE") or cfg.get("cacheDir") or "~/.cache/guitar-tab-video")
    os.makedirs(os.path.join(c, "tmp"), exist_ok=True)
    for k, v in (("TORCH_HOME", "torch"), ("HF_HOME", "huggingface"), ("TMPDIR", "tmp")):
        os.environ.setdefault(k, os.path.join(c, v))
    os.environ.setdefault("XDG_CACHE_HOME", c)


def main():
    use_cache_from_config()
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("audio")
    ap.add_argument("--out", default="song.json")
    ap.add_argument("--tab", help="also write a readable ASCII tab here (default: next to --out as tab.txt)")
    ap.add_argument("--title", default="")
    ap.add_argument("--artist", default="")
    ap.add_argument("--section", default="")
    ap.add_argument("--logo")
    ap.add_argument("--from", dest="t0", type=float, default=0.0)
    ap.add_argument("--to", dest="t1", type=float)
    ap.add_argument("--stem", help="an isolated guitar track; skips separation")
    ap.add_argument("--tuning", default="auto", choices=["auto"] + list(TUNINGS))
    ap.add_argument("--work", help="folder for the stem and intermediate files (default: <out dir>/audio2tab)")
    ap.add_argument("--max-fret", type=int, default=22)
    ap.add_argument("--min-amp", type=float, default=0.3, help="drop notes quieter than this (0-1); raise if there is junk")
    ap.add_argument("--part", default="lead", choices=["lead", "all"],
                    help="lead: keep only the lead/solo line (top single notes); all: everything incl. rhythm chords")
    ap.add_argument("--separator", default="demucs", choices=["demucs", "roformer"], help="guitar stem model")
    a = ap.parse_args()

    out_dir = os.path.dirname(os.path.abspath(a.out))
    work = a.work or os.path.join(out_dir, "audio2tab")
    os.makedirs(work, exist_ok=True)

    stem = a.stem or separate(a.audio, work, a.t0, a.t1, a.separator)
    offset = a.t0 if (not a.stem and (a.t0 or a.t1)) else 0.0  # separated window starts at t0
    notes, frames = transcribe(stem)
    for n in notes:
        n["t"] += offset
        n["e"] += offset
    if a.stem and (a.t0 or a.t1):
        notes = [n for n in notes if n["t"] >= a.t0 and (a.t1 is None or n["t"] <= a.t1)]
    raw = len(notes)
    json.dump([{k: (round(v, 3) if isinstance(v, float) else v) for k, v in n.items() if k != "bends"} for n in notes],
              open(os.path.join(work, "raw_notes.json"), "w"))

    tkey = detect_tuning(notes, frames) if a.tuning == "auto" else a.tuning
    tuning = TUNINGS[tkey]
    notes = clean(notes, a.min_amp)
    if a.part == "lead":
        n0 = len(notes)
        notes = lead_only(notes)
        log(f"lead only: kept {len(notes)} of {n0} notes")
    groups = group(notes)
    placed = finger(groups, tuning, a.max_fret)
    tab_notes = techniques(placed, tuning)
    if not tab_notes:
        print(json.dumps({"ok": False, "error": "no guitar notes found", "rawNotes": raw}))
        sys.exit(1)

    tempo, per, b0 = beat_grid(a.audio, a.t0, a.t1, tab_notes)
    nb = int(math.ceil((tab_notes[-1]["t"] - b0) / (4 * per))) + 1
    bars = [round(b0 + i * 4 * per, 3) for i in range(nb)]

    rel = lambda p: os.path.relpath(os.path.abspath(p), out_dir) if p else None
    song = {
        "title": a.title, "artist": a.artist, "section": a.section,
        "audio": rel(a.audio),
        "tuning": [name(m) for m in tuning],
        "stringNames": [NAMES[m % 12].lower() if i == 0 else NAMES[m % 12] for i, m in enumerate(tuning)],
        "countIn": False,
        "bars": bars,
        "notes": tab_notes,
        "source": {"kind": "audio", "separation": None if a.stem else ("bs-roformer-sw" if a.separator == "roformer" else "demucs htdemucs_6s"), "part": a.part, "transcription": "basic-pitch",
                   "tuning": TUNING_LABEL[tkey], "tempo": round(tempo, 1), "stem": rel(stem)},
    }
    if a.logo:
        song["logo"] = rel(a.logo)
    with open(a.out, "w") as f:
        json.dump(song, f, indent=1)

    tab_path = a.tab or os.path.join(out_dir, "tab.txt")
    head = f"{a.title or 'Untitled'}{' - ' + a.artist if a.artist else ''}{' (' + a.section + ')' if a.section else ''}\n"
    head += f"Tuning: {TUNING_LABEL[tkey]} ({' '.join(NAMES[m % 12] for m in reversed(tuning))})   Tempo ~{tempo:.0f} BPM   one cell = 1/16\n"
    head += "Auto-transcribed draft (demucs + basic-pitch): check octaves, strings and techniques by ear.\n\n"
    with open(tab_path, "w") as f:
        f.write(head + ascii_tab(tab_notes, tuning, per, b0))

    tech = {}
    for n in tab_notes:
        for k in ("bend", "release", "vib", "h", "p", "pm"):
            if n.get(k):
                tech[k] = tech.get(k, 0) + 1
    print(json.dumps({"ok": True, "out": a.out, "tab": tab_path, "stem": stem, "tuning": TUNING_LABEL[tkey],
                      "tempo": round(tempo, 1), "rawNotes": raw, "notes": len(tab_notes),
                      "first": tab_notes[0]["t"], "last": tab_notes[-1]["t"], "techniques": tech}, indent=2))


if __name__ == "__main__":
    main()
