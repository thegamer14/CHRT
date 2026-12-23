import { useMemo, useState } from "react";
import {
  autoChartMidi,
  listMidiTracks,
  type AutoChartResult,
  type LaneMapping,
  type MidiTrackInfo,
} from "../../core/autochart";
import { parseMidi, type MidiFile } from "../../core/midi";
import { isScoreFile, readScoreFile } from "../../core/scoreImport";
import { simplifyNotesFor } from "../../core/simplify";
import { Timing } from "../../core/timing";
import type {
  BpmPoint,
  ChartEvent,
  Difficulty,
  InstrumentId,
  Note,
  TimeSigPoint,
} from "../../core/types";
import { HARMONY_INSTRUMENTS, INSTRUMENTS, TARGET_INSTRUMENTS } from "../../core/types";
import { Button, Field, Modal, Toggle } from "../ui";

export interface AutoChartPayload {
  notes: Note[];
  harmonyNotes?: Note[];
  events: ChartEvent[];
  difficulties: Record<Difficulty, Note[]>;
  bpms: BpmPoint[];
  timeSigs: TimeSigPoint[];
  instrument: InstrumentId;
  mapping: LaneMapping;
  applyTempo: boolean;
  replace: boolean;
  trackName: string;
}

function pickDefaultTrack(tracks: MidiTrackInfo[]): number | null {
  if (!tracks.length) return null;
  const melodic = tracks.filter((track) => !track.isDrumChannel && track.noteCount > 0);
  const pool = melodic.length ? melodic : tracks;
  return [...pool].sort((a, b) => b.noteCount - a.noteCount)[0]?.index ?? null;
}

export function AutoChartDialog({
  onClose,
  onApply,
  defaultInstrument,
  resolution,
}: {
  onClose(): void;
  onApply(payload: AutoChartPayload): void;
  defaultInstrument: InstrumentId;
  resolution: number;
}) {
  const [fileName, setFileName] = useState("");
  const [midi, setMidi] = useState<MidiFile | null>(null);
  const [tracks, setTracks] = useState<MidiTrackInfo[]>([]);
  const [trackIndex, setTrackIndex] = useState<number | null>(null);
  const [instrument, setInstrument] = useState<InstrumentId>(() => {
    const fallback = HARMONY_INSTRUMENTS.includes(defaultInstrument) ? "vocals" : defaultInstrument;
    return TARGET_INSTRUMENTS.includes(fallback) ? fallback : "guitar";
  });
  const [sourceKind, setSourceKind] = useState<"midi" | "score">("midi");
  const [maxSimultaneous, setMaxSimultaneous] = useState(3);
  const [maxNotesPerSecond, setMaxNotesPerSecond] = useState(14);
  const [minNoteGapBeats, setMinNoteGapBeats] = useState(0.25);
  const [sustainGapBeats, setSustainGapBeats] = useState(0.125);
  const [sustainMinBeats, setSustainMinBeats] = useState(0.4);
  const [quantize, setQuantize] = useState(16);
  const [useMidiTempo, setUseMidiTempo] = useState(true);
  const [applyTempo, setApplyTempo] = useState(true);
  const [replace, setReplace] = useState(true);
  const [result, setResult] = useState<AutoChartResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [difficulties, setDifficulties] = useState<Record<Difficulty, Note[]> | null>(null);
  const [busy, setBusy] = useState(false);

  const defaultTrack = useMemo(() => pickDefaultTrack(tracks), [tracks]);

  const loadFile = async (file: File) => {
    setError(null);
    setResult(null);
    setWarnings([]);
    setDifficulties(null);
    setBusy(true);
    setFileName(file.name);
    try {
      const buffer = await file.arrayBuffer();
      const isXml = /\.xml$/i.test(file.name);
      const isMusicXml =
        isXml && /<score-(partwise|timewise)\b/i.test(new TextDecoder().decode(buffer));
      if (isXml && !isMusicXml) {
        throw new Error(
          "That .xml file is not a MusicXML score. Export the tab as MusicXML, .gp or .mid — TTML lyric files are not a chart source.",
        );
      }
      if (isScoreFile(file.name) || isMusicXml) {
        const score = await readScoreFile(buffer).catch((cause: unknown) => {
          throw new Error(
            `Could not read that score file: ${cause instanceof Error ? cause.message : "unsupported format"}`,
          );
        });
        setSourceKind("score");
        setMidi(score.midi);
        const info: MidiTrackInfo[] = score.tracks.map((track) => ({
          index: track.index,
          name: track.name,
          noteCount: track.notes,
          isDrumChannel: track.isPercussion,
          lyricCount: track.lyricCount,
          vocalNoteCount: 0,
        }));
        setTracks(info);
        setTrackIndex(pickDefaultTrack(info));
        setWarnings(score.warnings);
      } else {
        const parsed = parseMidi(buffer);
        setSourceKind("midi");
        setMidi(parsed);
        const info = listMidiTracks(parsed);
        setTracks(info);
        setTrackIndex(pickDefaultTrack(info));
      }
    } catch (cause) {
      setMidi(null);
      setTracks([]);
      setTrackIndex(null);
      setError(cause instanceof Error ? cause.message : "Could not read that file.");
    } finally {
      setBusy(false);
    }
  };

  const generate = () => {
    if (!midi) return;
    setError(null);
    try {
      const charted = autoChartMidi(midi, {
        resolution,
        trackIndex,
        target: "Expert",
        maxSimultaneous,
        maxNotesPerSecond,
        minNoteGapBeats,
        sustainGapBeats,
        sustainMinBeats,
        quantizeDenominator: quantize,
        useMidiTempo,
        laneMapping: sourceKind === "score" ? "tab" : "pitch",
        instrument,
      });
      const timing = new Timing(resolution, charted.bpms, charted.timeSigs);
      const context = {
        resolution,
        bpmAtTick: (tick: number) => timing.bpmAtTick(tick),
      };
      setDifficulties({
        Expert: charted.notes,
        Hard: simplifyNotesFor(instrument, charted.notes, "Hard", context),
        Medium: simplifyNotesFor(instrument, charted.notes, "Medium", context),
        Easy: simplifyNotesFor(instrument, charted.notes, "Easy", context),
      });
      setResult(charted);
    } catch (cause) {
      setResult(null);
      setDifficulties(null);
      setError(cause instanceof Error ? cause.message : "Could not chart that track.");
    }
  };

  const apply = () => {
    if (!result || !difficulties) return;
    onApply({
      notes: result.notes,
      harmonyNotes: result.harmonyNotes,
      events: result.events,
      difficulties,
      bpms: result.bpms,
      timeSigs: result.timeSigs,
      instrument,
      mapping: result.stats.mapping,
      applyTempo: applyTempo && useMidiTempo,
      replace,
      trackName: result.stats.trackName,
    });
    onClose();
  };

  return (
    <Modal
      title="Auto-chart from MIDI"
      subtitle="Turn a MIDI, Guitar Pro or MusicXML track into playable frets, GHL lanes, Pro Keys, drums or vocals, then clean it up by hand."
      onClose={onClose}
      wide
      footer={
        <>
          <span className="footer-note">
            {result
              ? result.stats.instrument === "vocals"
                ? `${result.stats.chartedNotes} vocal notes · ${result.stats.lyricEvents} lyric words ready${result.stats.movedToHarmony > 0 ? ` · ${result.stats.movedToHarmony} moved to Harmony 2` : ""}`
                : `${result.stats.chartedNotes} Expert notes ready${result.stats.lyricEvents > 0 ? ` · ${result.stats.lyricEvents} lyric words from the file` : ""}`
              : "Generate a preview first"}
          </span>
          <div className="footer-actions">
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" onClick={apply} disabled={!result}>
              Apply to chart
            </Button>
          </div>
        </>
      }
    >
      <div className="autochart-grid">
        <div className="autochart-col">
          <div className="panel-section">
            <h4>1. Source</h4>
            <label className="file-drop">
              <input
                type="file"
                accept=".mid,.midi,.gp,.gp3,.gp4,.gp5,.gpx,.gpdp,.musicxml,.mxl,.xml,audio/midi,application/xml"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) void loadFile(file);
                  event.target.value = "";
                }}
              />
              <span>{fileName || "Choose a .mid, .gp or MusicXML file"}</span>
            </label>
            {warnings.length > 0 && (
              <div className="warning">
                <ul>
                  {warnings.map((warning) => (
                    <li key={warning}>{warning}</li>
                  ))}
                </ul>
              </div>
            )}
            {tracks.length > 0 && (
              <Field label="Source track" hint="Any track can be charted to any instrument. Percussion tracks map to drum lanes and tracks with lyrics can become Vocals.">
                <select
                  className="input"
                  value={trackIndex ?? ""}
                  onChange={(event) => setTrackIndex(Number(event.target.value))}
                >
                  {tracks.map((track) => (
                    <option key={track.index} value={track.index}>
                      {track.name} · {track.noteCount} notes
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {!tracks.length && defaultTrack != null && (
              <p className="panel-note">Track {defaultTrack + 1} will be used.</p>
            )}
            {sourceKind === "score" && tracks.length > 1 && (
              <p className="panel-note">
                Scores with several vocal voices or backing-vocal tracks list each part separately
                here. To split a lead and backing vocal into PART VOCALS, HARM1 and HARM2
                automatically, open the score file directly instead.
              </p>
            )}
          </div>

          <div className="panel-section">
            <h4>2. Target</h4>
            <Field label="Instrument">
              <select
                className="input"
                value={instrument}
                onChange={(event) => setInstrument(event.target.value as InstrumentId)}
              >
                {TARGET_INSTRUMENTS.map((id) => (
                  <option key={id} value={id}>
                    {INSTRUMENTS[id].name}
                  </option>
                ))}
              </select>
            </Field>
            <p className="panel-note">
              {instrument === "vocals"
                ? "Vocals keep the track's pitch notes and lyrics: notes become singable pitches, lyric words and phrase markers carry over. Only Expert is written. Overlapping notes move to Harmony 2 so PART VOCALS stays one line, and lyrics from another track in the file are added when this track has none. Lead and backing parts split into PART VOCALS, HARM1 and HARM2 automatically when you open a score or auto-chart several vocal tracks from a MIDI."
                : instrument === "proKeys"
                  ? "Expert keeps the full 25-key range, Hard is thinned and chord-capped, and Medium/Easy fold into the 17-key window. Pro Keys is written to notes.mid as PART REAL_KEYS_X/H/M/E, not notes.chart. Lyrics found in the file are added to the Lyrics track when available."
                  : "All four difficulties are written: Expert exactly as charted, then Hard, Medium and Easy reduced with the documented rules (thinning, chord limits, lane caps). Lyrics found in the file are added to the Lyrics track when available."}
            </p>
          </div>

          <div className="panel-section">
            <h4>3. Apply</h4>
            <Toggle
              checked={replace}
              onChange={setReplace}
              label="Replace existing notes"
              hint="Off = append to the current track"
            />
            <Toggle
              checked={useMidiTempo}
              onChange={setUseMidiTempo}
              label="Import MIDI tempo map"
              hint="Useful when the audio was cut to the MIDI grid"
            />
            <Toggle
              checked={applyTempo}
              onChange={setApplyTempo}
              label="Write tempo changes into the chart"
            />
          </div>
        </div>

        <div className="autochart-col">
          <div className="panel-section">
            <h4>Charting rules</h4>
            <div className="option-grid">
              <Field label="Max chord size" hint="1–5">
                <input
                  className="input mono"
                  type="number"
                  min={1}
                  max={5}
                  value={maxSimultaneous}
                  onChange={(event) =>
                    setMaxSimultaneous(Math.min(5, Math.max(1, Number(event.target.value) || 1)))
                  }
                />
              </Field>
              <Field label="Max notes / sec" hint="Density cap">
                <input
                  className="input mono"
                  type="number"
                  min={1}
                  max={40}
                  value={maxNotesPerSecond}
                  onChange={(event) =>
                    setMaxNotesPerSecond(Math.min(40, Math.max(1, Number(event.target.value) || 1)))
                  }
                />
              </Field>
              <Field label="Repeat gap" hint="Beats before a fret may repeat">
                <input
                  className="input mono"
                  type="number"
                  step={0.0625}
                  min={0}
                  max={4}
                  value={minNoteGapBeats}
                  onChange={(event) => setMinNoteGapBeats(Math.max(0, Number(event.target.value) || 0))}
                />
              </Field>
              <Field label="Sustain gap" hint="Beats trimmed from long notes">
                <input
                  className="input mono"
                  type="number"
                  step={0.0625}
                  min={0}
                  max={2}
                  value={sustainGapBeats}
                  onChange={(event) => setSustainGapBeats(Math.max(0, Number(event.target.value) || 0))}
                />
              </Field>
              <Field label="Sustain threshold" hint="Beats before a note sustains">
                <input
                  className="input mono"
                  type="number"
                  step={0.0625}
                  min={0}
                  max={4}
                  value={sustainMinBeats}
                  onChange={(event) => setSustainMinBeats(Math.max(0, Number(event.target.value) || 0))}
                />
              </Field>
              <Field label="Quantize" hint="Grid division">
                <select
                  className="input"
                  value={quantize}
                  onChange={(event) => setQuantize(Number(event.target.value))}
                >
                  {[4, 8, 12, 16, 24, 32].map((value) => (
                    <option key={value} value={value}>
                      1/{value}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            <Button className="full-width" onClick={generate} disabled={!midi || busy}>
              {busy ? "Reading file…" : "Generate chart"}
            </Button>
            {error && <p className="warning">{error}</p>}
            {result && (
              <div className="result-card">
                <div className="result-grid">
                  <div>
                    <dt>{result.stats.instrument === "vocals" ? "Vocal notes" : "Notes"}</dt>
                    <dd>{result.stats.chartedNotes}</dd>
                  </div>
                  <div>
                    <dt>Chords</dt>
                    <dd>{result.stats.chords}</dd>
                  </div>
                  <div>
                    <dt>Too fast</dt>
                    <dd>{result.stats.skippedFast}</dd>
                  </div>
                  <div>
                    <dt>Source</dt>
                    <dd className="small">{result.stats.trackName}</dd>
                  </div>
                </div>
                {difficulties && result.stats.instrument !== "vocals" && (
                  <p className="panel-note">
                    Hard {difficulties.Hard.length} · Medium {difficulties.Medium.length} · Easy{" "}
                    {difficulties.Easy.length} notes
                    {result.stats.mapping === "tab" ? " · lanes from tab fingerings" : ""}
                    {result.stats.openNotes > 0 ? ` · ${result.stats.openNotes} open` : ""}
                    {result.stats.lyricEvents > 0
                      ? ` · ${result.stats.lyricEvents} lyric words from the file`
                      : ""}
                  </p>
                )}
                {result.stats.instrument === "vocals" && result.stats.movedToHarmony > 0 && (
                  <p className="panel-note">
                    {result.stats.movedToHarmony} overlapping notes move to Harmony 2 so Vocals stays
                    one line.
                  </p>
                )}
                <p className="panel-note">
                  Auto-charting is a starting point, not a finish line. Playtest and fix the
                  spots that feel wrong — especially fast runs and sustains.
                </p>
              </div>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}
