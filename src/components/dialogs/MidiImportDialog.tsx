import { useMemo, useState } from "react";
import type { MidiChartScan } from "../../core/midiChart";
import { listMidiTracks, type MidiTrackInfo } from "../../core/autochart";
import { instrumentForName } from "../../core/scoreImport";
import type { InstrumentId } from "../../core/types";
import { DIFFICULTIES, INSTRUMENTS, TARGET_INSTRUMENTS, isVocalPartInstrument } from "../../core/types";
import { Button, Modal } from "../ui";

export interface MidiImportOptions {
  trackIndexes: number[];
  includeLyrics: boolean;
  includeSections: boolean;
  includeStarPower: boolean;
}

export interface MidiAutoChartTrack {
  trackIndex: number;
  instrument: InstrumentId;
}

export interface MidiAutoChartOptions {
  tracks: MidiAutoChartTrack[];
  useMidiTempo: boolean;
}

type Mode = "chart" | "auto";

const FALLBACK_INSTRUMENTS: InstrumentId[] = [
  "guitar",
  "bass",
  "rhythm",
  "proKeys",
  "keys",
  "ghlGuitar",
  "ghlBass",
  "ghlRhythm",
];

const HELPER_TRACK_NAME = /^(events?|beat|venue|notes)$/i;

function isVocalSource(track: MidiTrackInfo): boolean {
  return instrumentForName(track.name) === "vocals" && (track.lyricCount > 0 || track.vocalNoteCount > 0);
}

function preferredInstrument(
  track: MidiTrackInfo,
  used: Set<InstrumentId>,
  allowFallback = true,
): InstrumentId | null {
  if (track.isDrumChannel) return used.has("drums") ? null : "drums";
  const guess = instrumentForName(track.name);
  if (guess === "vocals") {
    if (track.lyricCount > 0 || track.vocalNoteCount > 0) return "vocals";
  } else if (guess === "proKeys") {
    if (!used.has("proKeys")) return "proKeys";
    if (/real[ _-]?keys|pro[ _-]?keys/.test(track.name.toLowerCase())) return null;
    if (!used.has("keys")) return "keys";
  } else if (guess && !used.has(guess)) {
    return guess;
  }
  if (!allowFallback) return null;
  return FALLBACK_INSTRUMENTS.find((candidate) => !used.has(candidate)) ?? null;
}

export function MidiImportDialog({
  scan,
  fileName,
  audioName,
  onClose,
  onImport,
  onAutoChart,
  busy,
}: {
  scan: MidiChartScan;
  fileName: string;
  audioName: string;
  onClose(): void;
  onImport(options: MidiImportOptions): void;
  onAutoChart(options: MidiAutoChartOptions): void;
  busy: boolean;
}) {
  const [mode, setMode] = useState<Mode>("chart");
  const [selected, setSelected] = useState<number[]>(() =>
    scan.tracks.filter((track) => track.importable && track.total > 0).map((track) => track.trackIndex),
  );
  const [includeLyrics, setIncludeLyrics] = useState(true);
  const [includeSections, setIncludeSections] = useState(true);
  const [includeStarPower, setIncludeStarPower] = useState(true);

  const midiTracks = useMemo(() => listMidiTracks(scan.file), [scan.file]);
  const sourceTracks = useMemo(() => {
    const rockBandChart = midiTracks.some((track) =>
      /^part (guitar|bass|rhythm|keys|drums|vocals)\b/i.test(track.name.trim()),
    );
    return midiTracks.filter(
      (track) =>
        (track.noteCount > 0 || track.lyricCount > 0) &&
        !(rockBandChart && HELPER_TRACK_NAME.test(track.name.trim())),
    );
  }, [midiTracks]);

  const [autoSelection, setAutoSelection] = useState<Record<number, { enabled: boolean; instrument: InstrumentId }>>(
    () => {
      const out: Record<number, { enabled: boolean; instrument: InstrumentId }> = {};
      const used = new Set<InstrumentId>();
      const ranked = [...sourceTracks].sort((a, b) => b.noteCount - a.noteCount);
      ranked.forEach((track, index) => {
        const vocal = isVocalSource(track);
        const instrument = preferredInstrument(track, used, index < 6 || vocal);
        if (instrument) used.add(instrument);
        const guess = instrumentForName(track.name);
        const preset = guess && TARGET_INSTRUMENTS.includes(guess) ? guess : "guitar";
        out[track.index] = {
          enabled: Boolean(instrument),
          instrument: instrument ?? (track.isDrumChannel ? "drums" : preset),
        };
      });
      return out;
    },
  );
  const [useMidiTempo, setUseMidiTempo] = useState(true);

  const toggle = (index: number) =>
    setSelected((current) =>
      current.includes(index) ? current.filter((id) => id !== index) : [...current, index],
    );

  const toggleAuto = (index: number) =>
    setAutoSelection((current) => ({
      ...current,
      [index]: {
        instrument: current[index]?.instrument ?? "guitar",
        enabled: !current[index]?.enabled,
      },
    }));

  const setAutoInstrument = (index: number, instrument: InstrumentId) =>
    setAutoSelection((current) => ({
      ...current,
      [index]: { enabled: current[index]?.enabled ?? true, instrument },
    }));

  const chartTracks = scan.tracks.filter((track) => track.importable && track.total > 0);
  const hasVocals = chartTracks.some(
    (track) => track.instrument !== null && isVocalPartInstrument(track.instrument),
  );
  const bpmCount = scan.bpms.length;
  const autoTracks = sourceTracks
    .filter((track) => autoSelection[track.index]?.enabled)
    .map((track) => ({
      trackIndex: track.index,
      instrument: autoSelection[track.index]?.instrument ?? "guitar",
    }));
  const autoCount = autoTracks.length;

  return (
    <Modal
      title="MIDI file found"
      subtitle={`${fileName} — choose how to read it.`}
      onClose={onClose}
      wide
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          {mode === "chart" ? (
            <Button
              variant="primary"
              disabled={busy || selected.length === 0}
              onClick={() =>
                onImport({
                  trackIndexes: selected,
                  includeLyrics,
                  includeSections,
                  includeStarPower,
                })
              }
            >
              {busy ? "Importing…" : `Import ${selected.length} track${selected.length === 1 ? "" : "s"}`}
            </Button>
          ) : (
            <Button
              variant="primary"
              disabled={busy || autoCount === 0}
              onClick={() => onAutoChart({ tracks: autoTracks, useMidiTempo })}
            >
              {busy
                ? "Charting…"
                : `Auto-chart ${autoCount} track${autoCount === 1 ? "" : "s"}`}
            </Button>
          )}
        </>
      }
    >
      <div className="mode-switch" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={mode === "chart"}
          className={`mode-tab ${mode === "chart" ? "is-active" : ""}`}
          onClick={() => setMode("chart")}
        >
          Rock Band chart
          <span className="mode-sub">Notes already laid out per difficulty</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === "auto"}
          className={`mode-tab ${mode === "auto" ? "is-active" : ""}`}
          onClick={() => setMode("auto")}
        >
          Auto-chart a performance
          <span className="mode-sub">Same engine as Guitar Pro import</span>
        </button>
      </div>

      {mode === "chart" ? (
        <>
          <p className="panel-note">
            Read as a Rock Band / Clone Hero chart: pitches inside each difficulty band become
            notes, and phrase notes become star power. PART VOCALS keeps its pitch notes, lyrics
            and phrases, HARM1–HARM3 become Harmony 1–3, and PART REAL_KEYS_X/H/M/E become Pro Keys
            Expert/Hard/Medium/Easy with their lane shifts read as range shifts. Tempo comes from the MIDI itself
            {audioName ? `, with ${audioName} attached as the audio` : ", so import the song audio separately"}.
            A performance MIDI (a tab export, a piano roll) has no difficulty bands — switch to{" "}
            <strong>Auto-chart a performance</strong> for that.
          </p>

          <ul className="midi-track-list">
            {scan.tracks.map((track) => {
              const enabled = selected.includes(track.trackIndex);
              const selectable = track.importable && track.total > 0;
              return (
                <li
                  key={track.trackIndex}
                  className={`midi-track ${selectable ? "" : "is-disabled"} ${enabled ? "is-selected" : ""}`}
                >
                  <label className="midi-track-main">
                    <input
                      type="checkbox"
                      checked={enabled && selectable}
                      disabled={!selectable}
                      onChange={() => toggle(track.trackIndex)}
                    />
                    <span className="midi-track-name">
                      {track.trackName}
                      {track.instrument ? (
                        <span className="midi-track-map">
                          → {INSTRUMENTS[track.instrument].name}
                          {track.instrument.startsWith("ghl") ? " (6-fret)" : ""}
                        </span>
                      ) : (
                        <span className="midi-track-map is-muted">{track.reason ?? "ignored"}</span>
                      )}
                    </span>
                  </label>
                  <span className="midi-track-counts">
                    {track.instrument && isVocalPartInstrument(track.instrument)
                      ? `${track.counts.Expert} notes · ${track.lyricCount ?? 0} lyric words`
                      : track.instrument === "proKeys" && track.difficulty
                        ? `${track.difficulty} ${track.counts[track.difficulty]} ${track.counts[track.difficulty] === 1 ? "note" : "notes"}`
                        : DIFFICULTIES.map((difficulty) =>
                            track.counts[difficulty] ? `${difficulty[0]} ${track.counts[difficulty]}` : null,
                          )
                            .filter(Boolean)
                            .join(" · ") || "no notes"}
                  </span>
                </li>
              );
            })}
          </ul>

          <div className="midi-options">
            <label className="check-row">
              <input
                type="checkbox"
                checked={includeSections}
                onChange={(event) => setIncludeSections(event.target.checked)}
              />
              <span>
                Practice sections <span className="muted">({scan.sections} found)</span>
              </span>
            </label>
            <label className="check-row">
              <input
                type="checkbox"
                checked={includeStarPower}
                onChange={(event) => setIncludeStarPower(event.target.checked)}
              />
              <span>Star power, fills and solos</span>
            </label>
            <label className={`check-row ${hasVocals ? "" : "is-muted"}`}>
              <input
                type="checkbox"
                checked={includeLyrics && hasVocals}
                disabled={!hasVocals}
                onChange={(event) => setIncludeLyrics(event.target.checked)}
              />
              <span>
                Lyrics <span className="muted">({scan.lyricEvents} events)</span>
              </span>
            </label>
            <span className="midi-tempo muted mono">
              {bpmCount} tempo {bpmCount === 1 ? "point" : "points"} · {scan.timeSigs.length} time sig
              {scan.enhancedOpens ? " · open notes" : ""}
            </span>
          </div>
        </>
      ) : (
        <>
          <p className="panel-note">
            Turns each chosen track into notes on its target instrument — five-fret, six-fret GHL,
            Pro Keys or drum lanes — with density and chord limits, lane motion that follows the
            melody, and long notes as sustains. Tracks with lyrics or vocal pitches become Vocals:
            the lead goes to PART VOCALS and HARM1, and extra vocal tracks become HARM2 and HARM3.
            Lower difficulties are reduced from the result.
          </p>

          {sourceTracks.length === 0 ? (
            <p className="warning">
              This MIDI has no notes or lyrics to chart. Import it as a Rock Band chart, or add
              notes by hand.
            </p>
          ) : (
            <ul className="midi-track-list">
              {sourceTracks.map((track) => {
                const entry = autoSelection[track.index];
                const enabled = Boolean(entry?.enabled);
                const counts = [
                  track.noteCount > 0 ? `${track.noteCount} notes` : null,
                  track.lyricCount > 0 ? `${track.lyricCount} lyric words` : null,
                ]
                  .filter(Boolean)
                  .join(" · ");
                return (
                  <li
                    key={track.index}
                    className={`midi-track ${enabled ? "is-selected" : ""}`}
                  >
                    <label className="midi-track-main">
                      <input type="checkbox" checked={enabled} onChange={() => toggleAuto(track.index)} />
                      <span className="midi-track-name">
                        {track.name}
                        <span className="midi-track-map is-muted">{counts || "no notes"}</span>
                      </span>
                    </label>
                    <select
                      className="input compact"
                      value={entry?.instrument ?? "guitar"}
                      disabled={!enabled}
                      onChange={(event) => setAutoInstrument(track.index, event.target.value as InstrumentId)}
                    >
                      {TARGET_INSTRUMENTS.map((id) => (
                        <option key={id} value={id}>
                          {INSTRUMENTS[id].name}
                        </option>
                      ))}
                    </select>
                  </li>
                );
              })}
            </ul>
          )}

          <div className="midi-options">
            <label className="check-row">
              <input
                type="checkbox"
                checked={useMidiTempo}
                onChange={(event) => setUseMidiTempo(event.target.checked)}
              />
              <span>
                Use the MIDI tempo map{" "}
                <span className="muted">({bpmCount} tempo {bpmCount === 1 ? "point" : "points"})</span>
              </span>
            </label>
            <span className="midi-tempo muted mono">
              Expert is charted directly · Hard, Medium and Easy are reduced from it · Vocal
              tracks split into lead and HARM1–HARM3
            </span>
          </div>
        </>
      )}

      {scan.warnings.length > 0 && (
        <div className="warning">
          <ul>
            {scan.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </div>
      )}
    </Modal>
  );
}
