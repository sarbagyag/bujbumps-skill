#!/usr/bin/env python3
"""Time the notes of a song.json against its audio (score following).

  python3 sync.py align  song.json [--audio song.mp3] [--from SEC --to SEC] [--stem guitar.wav]
                                   [--lead 3.5] [--out song.json] [--report sync.png]
  python3 sync.py report song.json [--png sync.png] [--secs 8]
  python3 sync.py shift  song.json --by SEC          # nudge every time (and bars) by SEC

How `align` works
  * notes with `ts` (score seconds, from Guitar Pro / MusicXML) -> "score" mode: fit a global
    offset + tempo scale, then let each note move a little (strong rhythm prior).
  * notes with `col` (ASCII tab, no rhythm) -> "columns" mode: only the note ORDER is trusted;
    spacing is a weak hint.
  * notes that already have `t` -> "refine" mode: small local corrections only.
  Each note is matched on two cues: the pitch it should sound (harmonic CQT salience, so a
  wrong neighbouring note scores low) and a pick attack (onset strength; ties and legato
  notes ask for less). A dynamic programme finds the best monotone placement.

Output: `t` (seconds in the audio file) on every note, `bars` as times, `clip`, and `sync`
(mode, window, per-note confidence, list of weak notes). Always look at the report PNG.
"""
import argparse
import json
import math
import os
import sys

import numpy as np

SR = 22050
HOP = 256
FPS = SR / HOP
PMIN = 36  # C2
NB = 72  # C2..B7
STANDARD = [64, 59, 55, 50, 45, 40]


def note_midi(name):
    import librosa

    return int(round(librosa.note_to_midi(name)))


def load_song(path):
    with open(path) as f:
        return json.load(f)


def tuning_of(song):
    tun = song.get("tuning")
    if isinstance(tun, list) and tun:
        return [note_midi(t) if isinstance(t, str) else int(t) for t in tun]
    return STANDARD


# ---------------------------------------------------------------- features
def features(audio, t0=0.0, t1=None, stem=None, grid=True):
    """Returns (sal, onset, grid): sal = per-frame z-score of harmonic pitch salience (pitch x frame,
    row 0 = C2), onset = attack strength, grid = closeness to the song's 16th-note grid (0..1)."""
    import librosa

    src = stem or audio
    dur = None if t1 is None else max(0.5, t1 - t0)
    y, _ = librosa.load(src, sr=SR, mono=True, offset=max(0.0, t0), duration=dur)
    C = np.abs(librosa.cqt(y, sr=SR, hop_length=HOP, fmin=librosa.midi_to_hz(PMIN), n_bins=NB, bins_per_octave=12))
    L = np.log1p(30.0 * C / (C.max() + 1e-9))
    L = np.maximum(0.0, L - np.median(L, axis=1, keepdims=True))
    H = np.zeros((NB - 24, L.shape[1]))
    for k, w in ((0, 1.0), (12, 0.6), (19, 0.45), (24, 0.3)):
        H += w * L[k : k + NB - 24]
    # z-score each frame over the guitar range so the expected pitch only counts when it stands out
    lo, hi = 40 - PMIN, min(H.shape[0], 96 - PMIN)
    mu = H[lo:hi].mean(axis=0, keepdims=True)
    sd = H[lo:hi].std(axis=0, keepdims=True) + 1e-6
    loud = H[lo:hi].max(axis=0)
    gate = np.clip(loud / (np.percentile(loud, 80) + 1e-9), 0, 1)
    sal = np.clip((H - mu) / sd, -2.0, 4.0) * gate
    on = librosa.onset.onset_strength(y=y, sr=SR, hop_length=HOP)
    on = np.clip(on / (np.percentile(on, 97) + 1e-9), 0, 1.5)
    n = min(sal.shape[1], len(on))
    sal, on = sal[:, :n], on[:n]
    g = np.zeros(n)
    if grid:
        g = sixteenth_grid(on, n)
    return sal, on, g


def sixteenth_grid(on, n, bpm_hint=None):
    """Closeness (0..1) of each frame to a 16th-note grid built on tracked beats. The beat level is
    chosen by how much better than chance the grid explains the onsets; a weak grid fades out."""
    import librosa

    fr = np.arange(n)
    best = (0.0, None)
    starts = [bpm_hint] if bpm_hint else [60, 72, 85, 100, 120, 140, 160]
    for bpm0 in starts:
        try:
            _, beats = librosa.beat.beat_track(onset_envelope=on, sr=SR, hop_length=HOP, start_bpm=bpm0, units="frames")
        except Exception:
            continue
        if len(beats) < 6:
            continue
        per = float(np.median(np.diff(beats)))
        ticks = [b0 + (b1 - b0) * k / 4 for b0, b1 in zip(beats[:-1], beats[1:]) for k in range(4)]
        ticks = np.array([beats[0] - per * k / 4 for k in range(16, 0, -1)] + ticks + [beats[-1] + per * k / 4 for k in range(0, 17)])
        j = np.clip(np.searchsorted(ticks, fr), 1, len(ticks) - 1)
        dist = np.minimum(np.abs(fr - ticks[j - 1]), np.abs(fr - ticks[j])) / FPS
        gg = np.exp(-0.5 * (dist / 0.022) ** 2)
        lift = float(np.mean(on * gg) / (np.mean(on) * np.mean(gg) + 1e-9))
        if lift > best[0]:
            best = (lift, gg)
    if best[1] is None:
        return np.zeros(n)
    weight = float(np.clip((best[0] - 1.15) / 0.5, 0.0, 1.0))
    return best[1] * weight


def pitch_row(sal, p):
    i = p - PMIN
    if 0 <= i < sal.shape[0]:
        return sal[i]
    return np.zeros(sal.shape[1])


# ---------------------------------------------------------------- events
def build_events(song):
    tun = tuning_of(song)
    notes = song["notes"]
    if all("t" in n for n in notes) and not any("col" in n or "ts" in n for n in notes):
        mode, key = "refine", "t"
    elif all("ts" in n for n in notes):
        mode, key = "score", "ts"
    elif all("col" in n for n in notes):
        mode, key = "columns", "col"
    elif all("t" in n for n in notes):
        mode, key = "refine", "t"
    else:
        sys.exit("notes need `t`, `ts` or `col` on every note")
    order = sorted(range(len(notes)), key=lambda i: (notes[i][key], notes[i]["s"]))
    events = []
    for i in order:
        n = notes[i]
        pos = n[key]
        if events and abs(pos - events[-1]["pos"]) < (1e-3 if key != "col" else 0.5):
            events[-1]["idx"].append(i)
        else:
            events.append({"pos": pos, "idx": [i]})
    for e in events:
        ns = [notes[i] for i in e["idx"]]
        pitches = []
        for n in ns:
            s = int(n["s"])
            base = tun[s - 1] + int(n["f"]) if s - 1 < len(tun) else 60 + int(n["f"])
            if n.get("x"):
                continue
            span = [base]
            b = float(n.get("bend") or 0)
            if b:
                span = list(range(base, base + int(round(2 * b)) + 1))
            pitches.append(span)
        e["pitches"] = pitches
        if all(n.get("tie") for n in ns):
            e["w_on"] = 0.0
        elif all(n.get("h") or n.get("p") or n.get("slide") for n in ns):
            e["w_on"] = 0.45
        elif all(n.get("x") for n in ns):
            e["w_on"] = 0.8
        else:
            e["w_on"] = 1.0
    return mode, key, events


def event_salience(sal, ev):
    if not ev["pitches"]:
        return np.full(sal.shape[1], 0.5)
    rows = []
    for span in ev["pitches"]:
        rows.append(np.max(np.stack([pitch_row(sal, p) for p in span]), axis=0))
    return np.mean(np.stack(rows), axis=0)


# ---------------------------------------------------------------- dynamic programme
P = {"a": 0.9, "b": 0.6, "A": 1.0, "Bg": 0.7, "c": 1.0, "W": 0.1, "Wmax": 0.3, "beta": 1.0, "thr": 0.35}


def start_rewards(sal, on, grid, ev, W=None):
    """Reward for event `ev` starting at each frame: its pitch appears there (contrast with just
    before), a pick attack, and closeness to the song's 16th-note grid."""
    W = W or int(P["W"] * FPS)
    z = event_salience(sal, ev)
    cz = np.concatenate([[0.0], np.cumsum(z)])
    F = len(z)
    f = np.arange(F)
    after = (cz[np.minimum(f + W, F)] - cz[f]) / W
    before = (cz[f] - cz[np.maximum(f - W, 0)]) / W
    onm = np.maximum.reduce([on, np.roll(on, 1), np.roll(on, -1)])
    w = ev["w_on"]
    r = P["a"] * after + P["b"] * (after - before) * (0.4 + 0.6 * w) + P["A"] * w * onm + P["Bg"] * (0.35 + 0.65 * w) * grid
    if not ev["pitches"]:
        r = P["A"] * onm + P["Bg"] * grid
    return r, cz


def align_dp(sal, on, grid, events, exp_len, lam, band=None, lmax_s=3.0, lmin_s=0.035):
    """Monotone placement of events. Each event scores its start (start_rewards) plus how well its
    pitch holds over its own segment (mean z, capped at Wmax so long notes are not over-rewarded).
    exp_len[i]: expected frames between event i and i+1 (None = no prior); band: per-event limits."""
    F = sal.shape[1]
    M = len(events)
    NEG = -1e18
    Wmax = int(P["Wmax"] * FPS)
    R = [start_rewards(sal, on, grid, ev) for ev in events]
    score = np.full(F, NEG)
    lo0, hi0 = (band[0][0], band[1][0]) if band else (0, F)
    score[lo0:hi0] = R[0][0][lo0:hi0]
    back = np.zeros((M, F), dtype=np.int32)
    lmin = max(2, int(lmin_s * FPS))
    lmax_abs = int(lmax_s * FPS)
    # attack peaks no note explains are penalised: every real pick should belong to some tab note
    pk = (on > np.roll(on, 1)) & (on >= np.roll(on, -1)) & (on > P["thr"])
    cop = np.concatenate([[0.0], np.cumsum(np.where(pk, on, 0.0))])
    for i in range(1, M):
        prev = score
        best = np.full(F, NEG)
        arg = np.zeros(F, dtype=np.int32)
        e = exp_len[i - 1]
        lmax = lmax_abs if e is None else int(min(max(lmax_abs, 4 * e), 8 * FPS))
        if e is not None and lam >= 1.0:
            lmax = int(min(lmax, max(8, 3.5 * e)))
        lmin_i = lmin if (events[i]["w_on"] >= 1.0) else 2
        czp = R[i - 1][1]
        for l in range(lmin_i, min(lmax, F - 1) + 1):
            cand = np.full(F, NEG)
            g = np.arange(F - l)
            k = min(l, Wmax)
            inner = cop[np.maximum(g + 3, g + l - 2)] - cop[np.minimum(g + 3, g + l - 2)] if l > 5 else 0.0
            cand[l:] = prev[: F - l] + P["c"] * (czp[g + k] - czp[g]) / k - P["beta"] * inner
            if e is not None and lam > 0:
                r = math.log(l / max(e, 1.0))
                cand += -lam * r * r
            better = cand > best
            best[better] = cand[better]
            arg[better] = l
        cur = best + R[i][0]
        if band:
            mask = np.full(F, True)
            mask[band[0][i] : band[1][i]] = False
            cur[mask] = NEG
        score = cur
        back[i] = arg
    # the last event's own hold
    czl = R[-1][1]
    k = Wmax
    fr = np.arange(F)
    score = score + P["c"] * (czl[np.minimum(fr + k, F)] - czl[fr]) / k
    f = int(np.argmax(score))
    frames = [0] * M
    frames[-1] = f
    for i in range(M - 1, 0, -1):
        f = f - int(back[i][f])
        frames[i - 1] = f
    return frames, float(score.max())


def confidence(sal, on, events, frames):
    out = []
    for i, ev in enumerate(events):
        f = frames[i]
        nxt = frames[i + 1] if i + 1 < len(frames) else min(sal.shape[1], f + int(0.4 * FPS))
        s = event_salience(sal, ev)[f : max(f + 1, nxt)]
        out.append((float(np.mean(s)) if len(s) else 0.0, float(on[max(0, f - 1) : f + 2].max())))
    return out


# ---------------------------------------------------------------- global fit (score mode)
def fit_offset_tempo(sal, on, grid, events, pos, lo=0.975, hi=1.025):
    """pos: score seconds per event. Returns (offset_frames, scale): where the first note sits and how
    much faster/slower the recording is than the score tempo."""
    F = sal.shape[1]
    R = [start_rewards(sal, on, grid, ev)[0] for ev in events]
    best = (-1e18, 0, 1.0)
    for scale in np.arange(lo, hi + 1e-9, 0.0025):
        rel = np.round((np.array(pos) - pos[0]) / scale * FPS).astype(int)
        last = rel[-1]
        if last >= F:
            continue
        offs = np.arange(0, F - last)
        tot = np.zeros(len(offs))
        for i in range(len(events)):
            tot += R[i][offs + rel[i]]
        k = int(np.argmax(tot))
        if tot[k] > best[0]:
            best = (tot[k], int(offs[k]), float(scale))
    return best[1], best[2], pos[-1] - pos[0]


def refit_local(sal, on, grid, events, pred, span_s=8.0, max_shift_s=0.25):
    """A live band drifts against a fixed-tempo score. Slide each ~8 s stretch of the predicted
    times by the shift (within +-max_shift_s) that its notes like best, then smooth the shifts."""
    R = [start_rewards(sal, on, grid, ev)[0] for ev in events]
    F = sal.shape[1]
    pred = np.array(pred)
    span = int(span_s * FPS)
    ms = int(max_shift_s * FPS)
    shifts = np.zeros(len(events))
    centers = []
    for c0 in range(int(pred[0]), int(pred[-1]) + 1, span // 2):
        idx = [i for i in range(len(events)) if c0 <= pred[i] < c0 + span]
        if len(idx) < 4:
            continue
        best = (-1e18, 0)
        for d in range(-ms, ms + 1):
            tot = sum(R[i][min(F - 1, max(0, pred[i] + d))] for i in idx)
            if tot > best[0]:
                best = (tot, d)
        centers.append((c0 + span / 2, best[1]))
    if not centers:
        return pred
    cx = np.array([c for c, _ in centers])
    cy = np.array([d for _, d in centers], dtype=float)
    if len(cy) >= 3:  # median-smooth so one bad window cannot jump
        cy = np.array([np.median(cy[max(0, k - 1) : k + 2]) for k in range(len(cy))])
    shifts = np.interp(pred, cx, cy)
    return np.clip(np.round(pred + shifts).astype(int), 0, F - 1)


# ---------------------------------------------------------------- locate the passage in a long song
def locate(audio, events, approx_len_s):
    """Coarse search for where the passage sits in a long recording. Returns (t0, t1) seconds."""
    import librosa

    sal, on, _ = features(audio, grid=False)
    sal = np.maximum(sal, 0)
    # downsample 4x
    k = 4
    Fc = sal.shape[1] // k
    salc = sal[:, : Fc * k].reshape(sal.shape[0], Fc, k).max(axis=2)
    fps_c = FPS / k
    per = max(2, int(round(approx_len_s * fps_c / max(1, len(events)))))
    # query: per-event pitch masks, repeated `per` frames
    Q = []
    for ev in events:
        m = np.zeros(salc.shape[0])
        for span in ev["pitches"]:
            for p in span:
                if 0 <= p - PMIN < len(m):
                    m[p - PMIN] = 1
        Q += [m] * per
    Q = np.array(Q).T  # pitch x q
    Qn = Q / (np.linalg.norm(Q, axis=0, keepdims=True) + 1e-9)
    Xn = salc / (np.linalg.norm(salc, axis=0, keepdims=True) + 1e-9)
    Cst = 1.0 - Qn.T @ Xn  # q x F
    D, wp = librosa.sequence.dtw(C=Cst, subseq=True, step_sizes_sigma=np.array([[1, 1], [0, 1], [1, 0], [1, 2], [2, 1]]))
    end = int(np.argmin(D[-1]))
    wp = np.array(wp)[::-1]
    start = int(wp[0][1])
    return start / fps_c, end / fps_c


# ---------------------------------------------------------------- commands
def cmd_align(a):
    import librosa

    song = load_song(a.song)
    sdir = os.path.dirname(os.path.abspath(a.song))
    audio = a.audio or os.path.join(sdir, song["audio"])
    if not os.path.exists(audio):
        sys.exit(f"audio not found: {audio}")
    mode, key, events = build_events(song)
    notes = song["notes"]
    adur = librosa.get_duration(path=audio)

    # window
    if a.t_from is not None or a.t_to is not None:
        t0 = a.t_from or 0.0
        t1 = a.t_to if a.t_to is not None else adur
    elif mode == "refine":
        ts = [e["pos"] for e in events]
        t0, t1 = max(0.0, min(ts) - 1.0), min(adur, max(ts) + 2.0)
    else:
        if mode == "score":
            approx = events[-1]["pos"] - events[0]["pos"]
        else:
            approx = 0.2 * len(events)
        if adur <= max(60.0, approx * 1.8 + 20):
            t0, t1 = 0.0, adur
        else:
            s, e = locate(audio, events, approx)
            t0, t1 = max(0.0, s - 4.0), min(adur, e + 4.0)
            print(f"[sync] located passage around {s:.1f}s - {e:.1f}s; aligning inside {t0:.1f}-{t1:.1f}s", file=sys.stderr)

    sal, on, grid = features(audio, t0, t1, a.stem)
    F = sal.shape[1]
    M = len(events)
    pos = [e["pos"] for e in events]
    pins = {}
    for spec in a.pin:
        k, v = spec.split("=")
        pins[int(k)] = int(round((float(v) - t0) * FPS))

    def with_pins(band):
        if not pins:
            return band
        lo = np.zeros(M, dtype=int) if band is None else np.array(band[0]).copy()
        hi = np.full(M, F, dtype=int) if band is None else np.array(band[1]).copy()
        for k, f in pins.items():
            if 0 <= k < M:
                lo[k], hi[k] = max(0, f - 2), min(F, f + 3)
        return (lo, hi)

    if mode == "score":
        lo, hi = (a.tempo_range if a.tempo_range else (0.975, 1.025))
        off, scale, _ = fit_offset_tempo(sal, on, grid, events, pos, lo, hi)
        pred = off + np.round((np.array(pos) - pos[0]) / scale * FPS).astype(int)
        exp_len = [float(pred[i + 1] - pred[i]) for i in range(M - 1)]
        # drift correction: re-fit the offset per phrase (8 s windows), then only small local moves
        pred = refit_local(sal, on, grid, events, pred)
        win = int((a.band or 0.09) * FPS)
        band = (np.clip(pred - win, 0, F - 1), np.clip(pred + win + 1, 1, F))
        frames, _ = align_dp(sal, on, grid, events, exp_len, lam=a.rhythm or 6.0, band=with_pins(band))
        info = {"tempoScale": round(scale, 4), "offset": round(t0 + off / FPS - pos[0], 3)}
    elif mode == "refine":
        pred = np.round((np.array(pos) - t0) * FPS).astype(int)
        exp_len = [float(max(2, pred[i + 1] - pred[i])) for i in range(M - 1)]
        win = int((a.band or 0.25) * FPS)
        band = (np.clip(pred - win, 0, F - 1), np.clip(pred + win + 1, 1, F))
        frames, _ = align_dp(sal, on, grid, events, exp_len, lam=a.rhythm or 1.5, band=with_pins(band))
        info = {}
    else:
        gaps = [max(1.0, pos[i + 1] - pos[i]) for i in range(M - 1)]
        # pass 1: order only (very weak spacing hint scaled to the window)
        k0 = (F * 0.8) / max(1.0, sum(gaps))
        exp1 = [g * k0 for g in gaps]
        frames, _ = align_dp(sal, on, grid, events, exp1, lam=a.rhythm if a.rhythm is not None else 0.03, band=with_pins(None))
        # pass 2: re-estimate frames-per-column from pass 1, slightly stronger spacing hint
        ratios = [(frames[i + 1] - frames[i]) / gaps[i] for i in range(M - 1) if frames[i + 1] > frames[i]]
        k1 = float(np.median(ratios)) if ratios else k0
        exp2 = [g * k1 for g in gaps]
        frames, _ = align_dp(sal, on, grid, events, exp2, lam=a.rhythm if a.rhythm is not None else 0.08, band=with_pins(None))
        info = {"framesPerColumn": round(k1, 3)}

    if a.quantize and grid.max() > 0:
        q = []
        for i, f in enumerate(frames):
            if events[i]["w_on"] < 1.0 or i in pins:
                q.append(f)
                continue
            lo_, hi_ = max(0, f - 4), min(F, f + 5)
            k = lo_ + int(np.argmax(grid[lo_:hi_]))
            q.append(k if grid[k] > 0.5 else f)
        frames = [max(q[i], q[i - 1] + 1) if i else q[i] for i in range(len(q))]
    times = [round(t0 + f / FPS, 3) for f in frames]
    conf = confidence(sal, on, events, frames)
    for e, t in zip(events, times):
        for i in e["idx"]:
            notes[i]["t"] = t

    # bars -> times
    if song.get("bars"):
        bk = "col" if mode == "columns" else ("ts" if mode == "score" else None)
        src = np.array(pos, dtype=float)
        dst = np.array(times, dtype=float)
        newbars = []
        for b in song["bars"]:
            if isinstance(b, dict) and bk and bk in b:
                newbars.append(round(float(np.interp(b[bk], src, dst, left=np.nan, right=np.nan)), 3))
            elif isinstance(b, (int, float)):
                newbars.append(b)
        song["bars"] = [b for b in newbars if not (isinstance(b, float) and math.isnan(b))]

    # convert ASCII vibrato length (columns) into seconds
    if mode == "columns":
        colpos = np.array(pos, dtype=float)
        for n in notes:
            if n.get("vibCols"):
                t_end = float(np.interp(n["col"] + n["vibCols"] + 1, colpos, np.array(times)))
                n["vib"] = round(max(0.25, t_end - n["t"]), 3)

    weak = [i for i, (s, o) in enumerate(conf) if s < 0.5]
    first, last = times[0], times[-1]
    lead = a.lead
    tail_hold = max([float(notes[i].get("hold") or 0) for i in events[-1]["idx"]] + [1.2])
    song.setdefault("clip", {})
    if a.reset_clip or "start" not in song["clip"]:
        song["clip"]["start"] = round(max(0.0, first - lead), 3)
    if a.reset_clip or "end" not in song["clip"]:
        song["clip"]["end"] = round(min(adur, last + tail_hold + 1.5), 3)
    song["sync"] = {
        "mode": mode,
        "window": [round(t0, 3), round(t1, 3)],
        "pitchMatch": round(float(np.mean([c[0] for c in conf])), 3),
        "attackMatch": round(float(np.mean([c[1] for c in conf])), 3),
        "weakNotes": [{"t": times[i], "notes": [f"s{notes[j]['s']}f{notes[j]['f']}" for j in events[i]["idx"]], "pitch": round(conf[i][0], 2)} for i in weak][:40],
        **info,
    }
    out = a.out or a.song
    with open(out, "w") as f:
        json.dump(song, f, indent=1)
        f.write("\n")
    print(json.dumps({"ok": True, "out": out, "mode": mode, "events": M, "first": first, "last": last, "clip": song["clip"], "pitchMatch": song["sync"]["pitchMatch"], "attackMatch": song["sync"]["attackMatch"], "weak": len(weak), **info}, indent=2))
    if a.report:
        render_report(song, audio, a.report, sal_cache=(np.maximum(sal, 0), on, t0))


def render_report(song, audio, png, secs=8.0, sal_cache=None):
    """Piano-roll check: CQT pitch salience with each tab note drawn as a box where it was placed."""
    from PIL import Image, ImageDraw, ImageFont

    notes = sorted([n for n in song["notes"] if "t" in n], key=lambda n: n["t"])
    if not notes:
        sys.exit("no timed notes")
    tun = tuning_of(song)
    t_a = max(0.0, notes[0]["t"] - 1.0)
    t_b = notes[-1]["t"] + 1.5
    if sal_cache and sal_cache[2] <= t_a:
        sal, on, base_t = sal_cache
    else:
        sal, on, _ = features(audio, t_a, t_b, grid=False)
        base_t = t_a
    pit = [tun[n["s"] - 1] + n["f"] for n in notes]
    pmin, pmax = max(PMIN, min(pit) - 5), min(PMIN + sal.shape[0] - 1, max(pit) + 7)
    rowh, pxs = 9, 140
    rows = math.ceil((t_b - t_a) / secs)
    H1 = (pmax - pmin + 1) * rowh
    rowH = H1 + 60
    W = int(secs * pxs) + 70
    img = Image.new("RGB", (W, rows * rowH + 10), (14, 14, 22))
    d = ImageDraw.Draw(img)
    font = ImageFont.load_default(size=12)
    fontb = ImageFont.load_default(size=13)
    smax = np.percentile(sal, 99.5) + 1e-9
    for r in range(rows):
        ra = t_a + r * secs
        y0 = r * rowH + 6
        x0 = 60
        # heatmap
        f_a = int((ra - base_t) * FPS)
        f_b = int((ra + secs - base_t) * FPS)
        for p in range(pmin, pmax + 1):
            row = sal[p - PMIN]
            y = y0 + (pmax - p) * rowh
            if p % 12 in (1, 3, 6, 8, 10):
                d.rectangle([x0, y, x0 + secs * pxs, y + rowh - 1], fill=(20, 20, 30))
            for f in range(max(0, f_a), min(len(row), f_b)):
                v = min(1.0, row[f] / smax)
                if v < 0.18:
                    continue
                x = x0 + (f / FPS + base_t - ra) * pxs
                c = int(40 + 200 * v)
                d.rectangle([x, y + 1, x + pxs / FPS + 1, y + rowh - 2], fill=(c // 3, int(c * 0.55), c))
            if p % 12 == 4 or p % 12 == 9:
                names = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
                d.text((4, y - 2), f"{names[p % 12]}{p // 12 - 1}", fill=(150, 150, 170), font=font)
        # onset strip
        yb = y0 + H1 + 6
        for f in range(max(0, f_a), min(len(on), f_b)):
            x = x0 + (f / FPS + base_t - ra) * pxs
            h = min(1.0, on[f]) * 26
            d.line([x, yb + 26, x, yb + 26 - h], fill=(120, 120, 140))
        # seconds grid
        for s in range(int(math.ceil(ra)), int(ra + secs) + 1):
            x = x0 + (s - ra) * pxs
            d.line([x, y0, x, yb + 26], fill=(60, 60, 80))
            d.text((x + 2, yb + 30), f"{s}s", fill=(170, 170, 190), font=font)
        # notes
        for i, n in enumerate(notes):
            if not (ra - 1 <= n["t"] < ra + secs):
                continue
            nxt = notes[i + 1]["t"] if i + 1 < len(notes) else n["t"] + 0.5
            p = tun[n["s"] - 1] + n["f"]
            x = x0 + (n["t"] - ra) * pxs
            x2 = x0 + (min(nxt, n["t"] + 1.5) - ra) * pxs
            y = y0 + (pmax - p) * rowh
            col = (255, 196, 80) if not n.get("tie") else (200, 160, 255)
            d.rectangle([x, y - 1, max(x + 3, x2 - 1), y + rowh], outline=col, width=2)
            d.line([x, y0, x, y0 + H1], fill=(255, 196, 80, 90), width=1)
            d.text((x + 2, y - 14), f"{n['f']}", fill=col, font=fontb)
    img.save(png)
    print(json.dumps({"ok": True, "report": png, "rows": rows, "secondsPerRow": secs}))


def cmd_report(a):
    song = load_song(a.song)
    sdir = os.path.dirname(os.path.abspath(a.song))
    audio = a.audio or os.path.join(sdir, song["audio"])
    render_report(song, audio, a.png, secs=a.secs)


def cmd_shift(a):
    song = load_song(a.song)
    for n in song["notes"]:
        if "t" in n:
            n["t"] = round(n["t"] + a.by, 3)
    song["bars"] = [round(b + a.by, 3) if isinstance(b, (int, float)) else b for b in song.get("bars", [])]
    with open(a.out or a.song, "w") as f:
        json.dump(song, f, indent=1)
        f.write("\n")
    print(json.dumps({"ok": True, "shifted": a.by}))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("align")
    p.add_argument("song")
    p.add_argument("--audio")
    p.add_argument("--stem", help="isolated guitar stem to listen to instead of the full mix")
    p.add_argument("--from", dest="t_from", type=float)
    p.add_argument("--to", dest="t_to", type=float)
    p.add_argument("--lead", type=float, default=3.5, help="seconds of video before the first note (count-in)")
    p.add_argument("--rhythm", type=float, help="weight of the spacing prior (score 6, refine 1.5, columns 0.03 then 0.08)")
    p.add_argument("--band", type=float, help="max seconds a note may move from its predicted time (score 0.09, refine 0.25)")
    p.add_argument("--tempo-range", type=float, nargs=2, metavar=("LO", "HI"), help="score mode: recording tempo / score tempo search range (default 0.975 1.025)")
    p.add_argument("--quantize", action="store_true", help="snap final times to the detected 16th grid when within 40 ms")
    p.add_argument("--pin", action="append", default=[], metavar="IDX=SEC", help="fix note number IDX (0-based, in time order) at SEC; repeatable")
    p.add_argument("--reset-clip", action="store_true")
    p.add_argument("--out")
    p.add_argument("--report", help="also write a piano-roll PNG")
    p.set_defaults(fn=cmd_align)
    p = sub.add_parser("report")
    p.add_argument("song")
    p.add_argument("--audio")
    p.add_argument("--png", default="sync.png")
    p.add_argument("--secs", type=float, default=8.0)
    p.set_defaults(fn=cmd_report)
    p = sub.add_parser("shift")
    p.add_argument("song")
    p.add_argument("--by", type=float, required=True)
    p.add_argument("--out")
    p.set_defaults(fn=cmd_shift)
    a = ap.parse_args()
    a.fn(a)


if __name__ == "__main__":
    main()
