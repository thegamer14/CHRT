import { Modal } from "../ui";

const SHORTCUTS: [string, string][] = [
  ["Space", "Play / pause"],
  ["Click lane", "Place a note (drag to move, drag its right edge to sustain)"],
  ["Right-click", "Delete note or phrase"],
  ["1 – 6", "Place note at playhead in that lane"],
  ["O", "Toggle open note at playhead"],
  ["T", "Cycle HOPO / tap flag on selection"],
  ["P", "Star power phrase at playhead"],
  ["Delete", "Delete selection"],
  ["← / →", "Move selection, or scrub playhead"],
  ["↑ / ↓", "Move selection between lanes"],
  ["Ctrl + Z / Shift + Ctrl + Z", "Undo / redo"],
  ["Ctrl + A", "Select all notes in track"],
  ["Ctrl + wheel", "Zoom"],
  ["Shift + wheel", "Scroll horizontally"],
  ["Home / End", "Jump to start / end"],
];

export function HelpDialog({ onClose }: { onClose(): void }) {
  return (
    <Modal
      title="CHRT help"
      subtitle="A chart editor for Clone Hero songs, in the browser."
      onClose={onClose}
      wide
    >
      <div className="help-grid">
        <section>
          <h4>Keyboard and mouse</h4>
          <dl className="shortcut-list">
            {SHORTCUTS.map(([keys, action]) => (
              <div key={keys}>
                <dt>
                  <kbd>{keys}</kbd>
                </dt>
                <dd>{action}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section>
          <h4>Workflow</h4>
          <ol className="help-steps">
            <li>
              <strong>Import.</strong> Drop a song folder, a zip, a bare notes.chart or notes.mid,
              a Guitar Pro / MusicXML score, a TTML lyric file, or just an audio file. Metadata
              comes from song.ini when present. A chart MIDI is read as a Rock Band chart, with a
              picker for its instruments; PART VOCALS and HARM1–HARM3 come in as Vocals and
              Harmony 1–3. A performance MIDI can instead be auto-charted the same way a score is,
              one instrument per track. A score folder keeps its song.ogg and
              song.ini, so a tab and the song import together. A Rock Band package (.con or
              _rb3con, or a plain STFS file saved without an extension) is opened in place: its
              notes.mid and songs.dta come through, but the MOGG stems inside are not audio you
              can play, so load the song's mp3/ogg next to the chart.
            </li>
            <li>
              <strong>Sync.</strong> Detect the BPM from the audio, or set it by hand, then nudge
              the offset until the beat grid lines up with the waveform. With audio loaded, pick
              a part in Song → Audio sync and press Auto align to move the offset so that part's
              note starts land on the audio onsets; it leaves the offset alone when it finds no
              clear match. Detect scans the whole track; it folds double/half-time and dotted
              feels together and only writes a point where the tempo really settles somewhere new.
            </li>
            <li>
              <strong>No audio?</strong> Press play anyway: CHRT synthesizes the charted notes as a
              guide track with instrument sounds — guitar and bass plucks, electric-piano keys, a
              drum kit, a piano for Pro Keys, and a sung tone for Vocals and harmonies — so you
              can check rhythm before the song file is ready.
            </li>
            <li>
              <strong>Chart.</strong> Draw notes on the grid. Chords are notes in the same tick,
              sustains are dragged out from a note.
            </li>
            <li>
              <strong>Structure.</strong> Add practice sections and lyrics, or let CHRT suggest star
              power on the densest bars. Pressing it again refreshes its suggestions and leaves
              phrases you placed by hand alone; everything exports as events and S phrases.
            </li>
            <li>
              <strong>Lower difficulties.</strong> Use "Reduce Expert →" in the sidebar, then fix
              anything that plays badly.
            </li>
            <li>
              <strong>Export.</strong> Pick which instruments, audio and album art go in, then grab a
              zip with notes.chart, song.ini and the audio and drop it in Clone Hero's Songs folder.
            </li>
          </ol>
        </section>
      </div>

      <section className="help-section">
        <h4>Format notes</h4>
        <p>
          CHRT reads and writes the text <code>notes.chart</code> format used by Clone Hero,
          Moonscraper and YARG: tick-based <code>N</code> note lines, <code>B</code> and{" "}
          <code>TS</code> sync lines, <code>S</code> phrase lines and <code>E</code> events — plus
          lyrics as <code>phrase_start</code> / <code>lyric</code> / <code>phrase_end</code> events.
          Lead, bass, rhythm, keys, 6-fret GHL, 4/5-lane drums with cymbals and double kick, and
          vocals are supported. Pro Keys (25 keys, C2–C4), vocal pitch notes and harmony vocals
          (HARM1–HARM3) live only in notes.mid, so the export writes them there as PART REAL_KEYS_X/H/M/E
          and PART VOCALS / HARM1–HARM3. Importing or auto-charting vocals keeps the pitches and
          lyrics, and split lead/backing parts become PART VOCALS, HARM1, HARM2 and HARM3. Extra
          vocal notes that overlap the lead move to Harmony 2, and vocal slides (a `+` lyric)
          show as pitch-bend ramps in the Piano row and export as `+` lyrics. Auto-charting any
          instrument also adds lyrics found in the source file when it has them. Rock
          Band chart import reads PART REAL_KEYS_X/H/M/E as Pro Keys Expert/Hard/Medium/Easy and
          reads their lane-shift markers as range shifts. The Pro Keys roll uses Rock Band's
          keyboard section colours (red, yellow, blue, green, orange) beside a piano keyboard,
          and Vocals and Harmonies show their pitch notes in a Piano row under the lyrics.
        </p>
      </section>

      <section className="help-section">
        <h4>Built on the shoulders of</h4>
        <p className="panel-note">
          The format handling and charting conventions here come from the community's own tools and
          documentation:
        </p>
        <ul className="source-list">
          <li>
            <a href="https://moonscrapercharteditor.com" target="_blank" rel="noreferrer">
              Moonscraper Chart Editor
            </a>{" "}
            — the .chart format and editor conventions
          </li>
          <li>
            <a href="https://github.com/EFHIII/midi-ch" target="_blank" rel="noreferrer">
              midi-ch
            </a>{" "}
            — auto-charting approach: density limits, chord caps, sustain gaps
          </li>
          <li>
            <a href="https://github.com/Dirtmigurt/ConvertHero" target="_blank" rel="noreferrer">
              ConvertHero
            </a>{" "}
            — MIDI → .chart conversion and tempo tools
          </li>
          <li>
            <a href="http://docs.c3universe.com/rbndocs/index.php?title=Authoring" target="_blank" rel="noreferrer">
              RBN/C3 authoring docs
            </a>{" "}
            and the{" "}
            <a href="https://keepitfishy.com/doa/CustomsBookv1.pdf" target="_blank" rel="noreferrer">
              Customs Book
            </a>{" "}
            — note placement, chords, sustains, difficulty reductions
          </li>
          <li>
            <a href="https://wiki.yarg.in/wiki/Help:Charting" target="_blank" rel="noreferrer">
              YARG charting wiki
            </a>{" "}
            — modern charting conventions and file format documentation
          </li>
          <li>
            <a href="https://ignition4.customsforge.com/eof" target="_blank" rel="noreferrer">
              Editor on Fire
            </a>{" "}
            and{" "}
            <a href="https://rock-band-customs.gitlab.io/index.html" target="_blank" rel="noreferrer">
              Rock Band Customs
            </a>{" "}
            — authoring workflow reference
          </li>
        </ul>
      </section>
    </Modal>
  );
}
