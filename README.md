# CHRT

A chart editor for Clone Hero songs, for the browser or as a Windows desktop app. Import a song
folder, a `notes.chart` or a Rock Band `notes.mid`, chart notes on a snap grid against the
waveform, add lyrics, and export a playable package — all locally, with no upload.

```bash
npm install
npm run dev     # http://localhost:5180
npm run build   # static build in dist/
npm test        # headless checks for every format, timing and the MIDI importer
```

## Windows app

The same UI ships as a desktop app in `src-tauri/` (Tauri 2 + the system WebView2 runtime).

```bash
npm run desktop        # dev window against the Vite server
npm run desktop:exe    # release .exe, no installer
npm run desktop:build  # release build + NSIS installer
```

Outputs:

- `src-tauri/target/release/CHRT.exe` — portable single executable, run it from anywhere.
- `src-tauri/target/release/bundle/nsis/CHRT_0.1.0_x64-setup.exe` — per-user installer with a
  Start menu entry and uninstaller.

In the app, **Export** opens a native *Save as* dialog instead of dropping a file into
Downloads, and *Show in folder* jumps to what you saved. Everything else — drag-and-drop song
folders, audio playback, lookups — works the same as in the browser.

Building needs the Rust MSVC toolchain plus the Visual Studio C++ build tools:
`rustup toolchain install stable-x86_64-pc-windows-msvc`.

`src-tauri/rust-toolchain.toml` pins that MSVC toolchain so the build never falls back to the GNU
one. Windows 10/11 already ship the WebView2 runtime the app renders with. The window icon is
generated from `build/icon.png` (`node scripts/make-icon.mjs` draws it, `tauri icon` expands it).

## Instruments

| Group | Tracks |
| --- | --- |
| Guitar & Keys | Lead Guitar `[Single]`, Bass `[DoubleBass]`, Rhythm `[DoubleRhythm]`, Keys `[Keyboard]`, GHL Guitar/Bass/Rhythm `[GHL*]` |
| Drums | 4-lane kit with cymbal markers, 5-lane green tom, double kick (`N 32`) |
| Vocals | lyrics + phrases (Clone Hero has no vocal note lane) |

Each note instrument has Easy/Medium/Hard/Expert. Vocals are song-wide.

## What it does

**Import**
- A Clone Hero song folder (drag it in), a `.zip` of one, a bare `notes.chart`, a `notes.mid`,
  a TTML lyric file, or just audio.
- `song.ini` metadata takes precedence over the chart header, the way Clone Hero does it.
- **Chart MIDI** (`notes.mid`) is read as a Rock Band chart, not as a performance: `PART GUITAR`,
  `PART BASS`, `PART RHYTHM`, `PART KEYS`, `PART DRUMS`, `PART VOCALS` and the `PART * GHL`
  variants, split into difficulties by pitch band (96–100 = Expert, 84–88 = Hard, …). Star power
  (`116`), solos (`103`), fills (`120`), tap/HOPO flags (`104`/`101`), sections from `EVENTS`
  text, tempo/time-signature and `FF 05` lyrics all come across. `PART VOCALS` keeps its pitch
  notes, lyrics and phrases, and `HARM1`–`HARM3` become Harmony 1–3 (a distinct HARM1 keeps its
  own notes; an exact copy of PART VOCALS is rebuilt from the lead with shared phrases). A picker
  shows what was found and lets you choose which instruments to import.
- **Performance MIDI** (a tab export, a piano roll, a MIDI transcription) is not a Rock Band
  chart — the same picker offers **Auto-chart a performance**, which lays out notes per chosen
  track (five-fret, six-fret GHL, Pro Keys, drums, or vocals with harmonies), with Expert charted
  and the lower difficulties reduced. Lyrics found in the file come across with any target
  instrument, and overlapping notes in a vocal part move to Harmony 2.
- **TTML lyrics** (Apple Music) are converted to `phrase_start` / `lyric` / `phrase_end` events
  with word timing, `-` syllable joins and backing vocals skipped.
- **Rock Band packages** (`.con`, `_rb3con` and other plain STFS containers) are opened in place:
  the `notes.mid` inside goes through the chart importer, and `songs.dta` supplies the title and
  artist. The audio in these packages is per-instrument MOGG stems, which a browser audio graph
  cannot mix, so load the song's mp3/ogg next to it.
- **Guitar Pro and MusicXML** (`.gp3`, `.gp4`, `.gp5`, `.gpx`, `.gp`, `.musicxml`, `.xml`,
  `.mxl`) are read with alphaTab; every track is auto-charted into its instrument (five-fret,
  six-fret GHL, drums, Pro Keys for piano/keyboard tracks, or vocals), with the score's tempo
  map, time signatures, sections and lyrics carried over. Keyboard tracks become Pro Keys;
  vocal tracks keep their pitch notes and lyrics. When a vocal track holds a lead and backing
  voice (separate voices, staves or several vocal tracks), the lead goes to PART VOCALS and
  HARM1 and the backing parts go to HARM2 and HARM3. Extra notes that overlap the lead line move
  to Harmony 2 so each vocal part stays one note at a time.
- Drop the tab **inside its song folder** and the audio and `song.ini` next to it are imported
  too — the tab file alone is only half a song.
- Pro-drum accents and ghosts are read from `N 34–37` / `N 40–43` and from MIDI velocity
  (127/1 with `ENABLE_CHART_DYNAMICS`), edited with the Accent/Ghost buttons and written back.
- Real-guitar tracks are reported in the import summary instead of being silently rewritten.
  Rock Band `.mid` files holding `PART VOCALS` + `HARM1`–`HARM3` import their vocal harmonies in
  both modes; `PART REAL_KEYS_X/H/M/E` import as Pro Keys Expert/Hard/Medium/Easy with their
  lane shifts read as range shifts (not playable notes).

**Edit**
- One timeline canvas: waveform, bar/beat grid, snap subdivisions, note lanes, star power
  strip, section markers, lyric lane, a Piano pitch row for vocals and harmonies, and a
  full-song overview map.
- Click a lane to place a note, drag to move it, drag its right edge to size a sustain.
  Right-click deletes. Shift-click extends the selection.
- Chords are notes on the same tick; the writer keeps tick order valid.
- Open notes, HOPO/tap flags, drum cymbals and double kick, star power phrases, practice
  sections, tempo and time-signature changes are editable and round-trip.
- Lyrics have their own tab: add a line at the playhead, edit a line's text, delete it, or jump
  to it. Lines are grouped from phrase markers, exactly as the format stores them.
- Undo/redo, snap 1/4–1/64 including triplets, zoom, playback rate, autosave.

**Auto-chart from MIDI**
Takes a MIDI track — or a Guitar Pro / MusicXML score (`.gp3`, `.gp4`, `.gp5`, `.gpx`, `.gp`,
`.gpdp`, `.musicxml`, `.xml`, `.mxl`), which is read into the same MIDI model — and converts it
into any instrument: five-fret (Lead, Bass, Rhythm, Keys), Pro Keys, six-fret GHL, drums, or
Vocals. Notes get a density cap, chord cap, pitch → lane mapping with consistent hand motion,
repeat-fret avoidance and sustains from note lengths. Percussion tracks map General MIDI drum
notes to kick, snare, hi-hat, tom and crash lanes with cymbal flags; any track can be sent to
drums by pitch. **Pro Keys** keeps the absolute piano pitch in MIDI notes 48–72 (C2–C4), wraps
notes by octave into that range, keeps chords and sustains, and folds Medium/Easy into the
17-key window. **Vocals** keep the track's pitch notes (36–84) and timed lyric words, with
phrase markers built from the source's phrases, lyrics or note runs. When several vocal tracks
or voices are charted together, the lead part becomes PART VOCALS and HARM1, and backing parts
become HARM2 and HARM3 (identical harmony copies are skipped, extra parts are reported).
Notes that overlap inside a vocal part are not kept on the same line: the extra notes move to
Harmony 2 (and to Harmony 3 if Harmony 2 also has a note there), so PART VOCALS stays one note at
a time. Vocal slides — notes whose lyric ends in `+` — are stored as slide notes and drawn as
pitch-bend ramps in the Piano row. Lyrics found anywhere in the source file are added to the
Lyrics track for other instruments too when the file has them, including `FF 01` lyric text on
vocal tracks. A draft to playtest, not a finished chart.

**Lower difficulties**
"Reduce Expert →" builds a lower difficulty using the documented conventions. Five-fret/GHL:
lane caps (5 → 4 → 3), no 32nds, capped chords, shorter sustains, bigger gaps at higher tempos.
Pro Keys: Hard keeps all 25 keys with thinned 3-note chords; Medium and Easy fold notes into the
17-key window, drop to single notes and open up the gaps.

**Pro Keys, vocal pitches and harmonies**
The editor has a 25-lane Pro Keys instrument (C2–C4) and HARM1–HARM3 vocal parts under Vocals.
The Pro Keys piano roll uses Rock Band's five keyboard colour sections — red on the lowest five
keys (C2–E2), yellow on the next seven (F2–B2), blue on C3–E3, green on F3–B3 and orange on the
top C4 — with darker sharps, and its lane gutter is a piano keyboard. Vocals and harmony parts
get a Piano row under the lyrics that draws their pitch notes on a piano-roll pitch scale; click
the row to add a note, drag to move it, drag its right edge to resize or right-click to delete.
Slide notes (pitch bends from a `+` lyric) draw as a ramp from the previous note's pitch, and
the selection panel marks them "slide (pitch bend)".
They export only in `notes.mid`: Pro Keys as `PART REAL_KEYS_X/H/M/E` (initial range marker on
every difficulty, lane shifts on Expert/Hard when notes leave the 17-key window), vocals as
`PART VOCALS` with pitch notes, lyrics (and `+` lyrics for slides) and phrases, and harmonies as `HARM1`, `HARM2`, `HARM3`
in that order (HARM1 carries the shared phrases and the lead line, HARM2 holds backing 1, HARM3
holds the third part's lyrics without phrases). Vocal lyrics are snapped to note starts on export,
and harmony phrases are widened so HARM1 covers every harmony note and HARM2 covers every HARM3
note. `.chart` files cannot hold any of these, so the export dialog turns on `notes.mid`
automatically and warns if it is switched off.

**Export**
A zip with `FolderName/notes.chart`, `song.ini` and `song.ogg|mp3|wav`, ready for Clone Hero's
`Songs` folder. Stem song folders keep every stem (`song.ogg`, `guitar.ogg`, `rhythm.ogg`,
`drums.ogg`, `vocals.ogg`, ...) under its own file name, and a single audio file is written as
`song.<ext>`. CHRT mixes all stems into one track for the waveform, playback and auto align.
The export dialog is the option panel: uncheck instruments to drop them from the
chart, the MIDI and the `diff_*` ratings; choose whether the audio and `album.png` go in; and
optionally add `notes.mid` (Clone Hero loads the MIDI instead of the chart when both are present,
so it's off by default). `song.ini` writes the chart offset as `delay` (whole milliseconds, as
Clone Hero and YARG read it) and keeps `offset` for older CHRT files. `notes.chart`, `song.ini` and
`notes.mid` can also be saved separately.

**Smart tools**
- **Tempo detection** across the whole track: overlapping windows are analysed (onset envelope →
  autocorrelation → best beat period and phase) and smoothed against their neighbours, so one
  tempo carries through the song. Readings that are the same pulse at another metrical level
  (double/half time, dotted or triplet feel) are folded together; a section only becomes a tempo
  point when the tempo demonstrably settles somewhere new — a shift persisting for at least four
  windows — and its boundary is then placed on the change itself rather than on a window edge.
  The number it reports is the strongest pulse, not necessarily the one a chart used: a song that
  is charted at 130 BPM in a dotted feel may come back as 87, and the BPM field is the place to
  correct that.
- **Auto align**: with audio loaded, pick a part in the Song tab's Audio sync section and press
  Auto align. CHRT compares that part's note starts with the song's spectral-flux onsets (FFT,
  bands up to 6 kHz) across a ±20 second range and sets the offset to the best match. When
  repeated beats give several near-equal peaks, it keeps the one nearest the current offset. It
  keeps the old offset and says so when the match is weak or ambiguous; use another part or
  nudge the offset by hand if needed.
- **Guide track**: with no audio loaded, playback synthesizes the chart itself with an
  instrument-style sound for every part — plucked electric guitar and bass, electric-piano keys,
  a drum kit (kick, snare, hi-hat, toms, ride and crash from the lane and cymbal flags), a piano
  tone for Pro Keys and a sung vowel tone for Vocals and harmonies, following each note's pitch
  and sustain. It plays one difficulty per instrument (Expert when present). Nothing is written
  to the export; it is only for the editor's transport.
- **Star power suggestions** on the densest measure-aligned passages, spaced out and kept clear
  of existing phrases.
- **Online metadata**: title + artist → album/year via iTunes Search (MusicBrainz fallback) and
  600px cover art, saved as `album.png`.
- **Online lyrics**: synced LRC from LRCLIB, converted to timed lyric phrases.


## Keyboard

| Key | Action |
| --- | --- |
| `Space` | Play / pause |
| `1` – `6` | Place a note at the playhead in that lane |
| `O` | Toggle an open note at the playhead |
| `T` | Cycle HOPO → tap → auto on the selection |
| `P` | Star power phrase at the playhead |
| `Delete` | Delete the selection |
| `←` / `→` | Move the selection; with nothing selected, scrub the playhead |
| `↑` / `↓` | Move the selection between lanes |
| `Ctrl+Z` / `Ctrl+Shift+Z` | Undo / redo |
| `Ctrl+A` | Select every note in the track |
| `Ctrl+wheel` / `Shift+wheel` | Zoom / scroll |
| `Home` / `End` | Jump to start / end |

## Format notes

- `[Song]`, `[SyncTrack]` (`B` × 1000, `TS` numerator/exponent), `[Events]` (`E "text"`).
- `<tick> = N <type> <sustain>` with lane 0–4, open 7, HOPO/strum 5/6, GHL black-3 lane 8,
  drum cymbals 66–68, double kick 32, 5-lane green tom 5.
- `<tick> = S 2 <length>` star power, `S 64/65/66` fills and rolls, local `E solo` events.
- Lyrics: `E "phrase_start"`, `E "lyric <syllable>"`, `E "phrase_end"`, ordered so the phrase end
  precedes a phrase start at the same tick. `phase_*` (the old misspelling) is accepted on import.
- Resolution defaults to 192 PPQ. `Offset` is seconds in the chart; `song.ini` stores it in
  milliseconds as `delay` (and as `offset`, which CHRT also accepts on import).

Not implemented: **PS3 `.pkg`** and **encrypted `.con` payloads**. A `.pkg` wraps its contents in
EDAT, encrypted with a per-song key that only the console holds, so the chart cannot be recovered
offline. Plain STFS packages (the usual Rock Band Network download, sometimes saved without an
extension) are read directly; if a package is encrypted or non-standard CHRT says so and asks for
an unpacked folder instead. In Rock Band chart import, PART VOCALS and HARM1–HARM3 become Vocals
and Harmony 1–3; PART REAL_KEYS_X/H/M/E become Pro Keys Expert/Hard/Medium/Easy, and their
lane-shift marker notes (pitches 0, 2, 4, 5, 7, 9) are read as range shifts, not notes.

Third-party: Guitar Pro and MusicXML parsing is done by [alphaTab](https://alphatab.net), used
unmodified under the MPL-2.0. Online lookup uses the public iTunes Search, MusicBrainz and LRCLIB
APIs and needs no account or key.

## Project layout

```
src/core/        chart model, timing, .chart parser/writer, song.ini, MIDI, MIDI chart importer,
                 lyrics, TTML, auto-chart, reductions
src/audio/       WebAudio transport, waveform peak pyramid, guide-track synth
src/components/  timeline canvas, song map, transport, sidebar, inspector, dialogs
src/io/          zip/folder import & export, project files, autosave
src/state/       chart + undo history
```

Autosave keeps the chart (not the audio blob) in `localStorage`; re-import the audio after a
reload.

## Built on community work

Format handling and charting conventions come from the rhythm-game community:
[Moonscraper Chart Editor](https://moonscrapercharteditor.com) (the `.chart` format),
[midi-ch](https://github.com/EFHIII/midi-ch) (auto-charting approach),
[ConvertHero](https://github.com/Dirtmigurt/ConvertHero) (MIDI → `.chart`),
[RBN/C3 authoring docs](http://docs.c3universe.com/rbndocs/index.php?title=Authoring) and the
[Rock Band 3 Customs Book](https://keepitfishy.com/doa/CustomsBookv1.pdf) (note placement,
chords, difficulty reductions), the [YARG charting wiki](https://wiki.yarg.in/wiki/Help:Charting)
and the [chart format specification](https://chart-spec.enchor.us) (modern conventions, MIDI
instrument tracks, lyrics), plus [Editor on Fire](https://ignition4.customsforge.com/eof) and the
[Rock Band Customs Project](https://rock-band-customs.gitlab.io/index.html) for workflow
reference.
