# The style (measured from the reference video)

The reference is a 1080×1920, 30 fps, 44.5 s solo tutorial. Every number below is in `DEFAULT_STYLE` (`scripts/lib/geometry.mjs`); change it there for all videos, or in `song.style` for one.

## Palette

| role | colour |
| --- | --- |
| background navy | `#252643` (tab panel `#282946`) |
| warm corner glow (bottom-left) | `#4a2c22` |
| title | cream `#ebdac3`, Inter 800, 64px, centred at y≈90 |
| subtitle "Artist · Section" | gold `#ecb24c`, 32px, y≈150 |
| playhead, active chip, active disc | `#fbd38a` / `#ffc861` with a glow |
| tab chips | white bold on `#1c1c36` |
| fret numbers | `#9c8062`; the active fret number glows gold |

## Layout, top to bottom

1. **Header**:
   - Logo at (97, 93), 128px.
   - Title and subtitle centred.
   - A faint logo watermark (≈680px, 24% opacity, slow rotation) sits behind the neck on the right.
2. **Tab panel**, y 190–559:
   - Six lines from y=266.5, 53px apart, labelled e B G D A E at the left.
   - A fixed gold playhead at x=300.
   - The tab scrolls right→left at a constant **436 px/s**.
   - The current note's chip turns gold.
   - Notation is drawn on the strip:
     - bends: an arrow up with "full" / "½", a dashed hold line, a release curve with ▼;
     - H / P arcs over hammer/pull pairs;
     - slide lines;
     - vibrato waves above the note;
     - "P.M. ----" brackets;
     - ties in parentheses;
     - bar lines.
   - Count-in pill "Solo starts in 3·2·1" on the G line at x≈580, with digits counting down to the first note.
3. **Fretboard**, filling the rest:
   - A rosewood neck at **44°**: nut off the top-left, body bottom-right, high e on the upper-right edge.
   - 22 frets with real scale spacing.
   - Pearl dots at 3 5 7 9 15 17 19 21, and a double at 12.
   - Cream binding, a black offset body, a white pickguard and three single coils past fret 22.
   - Fret numbers sit along the outside of the top edge, ≈96px off the board.

## Motion

- **Active note**:
  - A gold disc (58px, fret number inside) pops in with `back.out` on the string between the frets (30% back from the fret wire).
  - A ring pulses out (short notes) or holds at 1.6× while it sounds (sustained notes).
  - A technique pill appears beside it: "full bend", "bend & release", "release", "hammer-on", "pull-off", "slide", "vibrato", "palm mute" (first note of a run), "harmonic", "dead note". Pills never overlap; each ends when the next begins.
- **Next notes**: the next 3 onsets show as ghost outline rings up to 1.6 s ahead.
- **Slides**: the disc glides from the previous fret.
- **Bends** (animated on the neck, not only labelled):
  - The string itself bends. A bright copy of that string runs from the nut end to the bridge end through the fretted point, and that point is pushed sideways: about 0.9 of a string gap for a full bend, 0.55 for a half bend, toward the low strings on strings 1–4.
  - The disc rides the full distance with the string (0.08–0.2 s `power2.out`). A faint ring stays on the fret, and an arrow shows the push direction.
  - On a release, string and disc ease back (`power2.inOut`) at the release point. A held bend without a release comes back when the note ends.
  - Pre-bends start already pushed.
- **Vibrato**: the disc wobbles ±4.5px.
- **Camera**:
  - Pans along the neck to keep the coming notes in frame: aim at the mean fret of the next 6 onsets, move only when it leaves a 90px dead zone, clamp to frets 5–17, 0.75 s `sine.inOut`.
  - At rest it frames fret 12.
- **Audio**: the original song from `clip.start`. The reference has a 4-click count-in before the solo's downbeat.

## Things that read wrong if changed

- The tab must scroll at constant speed, not jump per note. Viewers read rhythm from the spacing.
- The chip at the playhead and the neck disc must change on the same frame.
- Keep the high e on the side nearest the tab panel, so the string order matches the tab lines above it.
