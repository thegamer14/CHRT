import { useMemo, useState } from "react";
import type { MidiChartScan } from "../../core/midiChart";
import { listMidiTracks } from "../../core/autochart";
import { instrumentForName } from "../../core/scoreImport";
import type { InstrumentId } from "../../core/types";
import { DIFFICULTIES, INSTRUMENTS } from "../../core/types";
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

const GUITAR_INSTRUMENTS: InstrumentId[] = ["guitar", "bass", "rhythm", "keys"];

function preferredInstrument(name: string, used: Set<InstrumentId>): InstrumentId | null {
  const guess = instrumentForName(name);
  const candidates = [
    guess && guess !== "drums" && guess !== "vocals" ? guess : null,
    "guitar",
    "bass",
    "rhythm",
    "keys",
  ].filter((value): value is InstrumentId => Boolean(value));
  return candidates.find((candidate) => !used.has(candidate)) ?? null;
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
  const melodicTracks = useMemo(
    () => midiTracks.filter((track) => track.noteCount > 0 && !track.isDrumChannel),
    [midiTracks],
  );

  const [autoSelection, setAutoSelection] = useState<Record<number, { enabled: boolean; instrument: InstrumentId }>>(
    () => {
      const out: Record<number, { enabled: boolean; instrument: InstrumentId }> = {};
      const used = new Set<InstrumentId>();
      const ranked = [...melodicTracks].sort((a, b) => b.noteCount - a.noteCount);
      ranked.forEach((track, index) => {
        const instrument = index < 3 ? preferredInstrument(track.name, used) : null;
        if (instrument) used.add(instrument);
        out[track.index] = {
          enabled: Boolean(instrument),
          instrument: instrument ?? "guitar",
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
  const hasVocals = chartTracks.some((track) => track.instrument === "vocals");
  const bpmCount = scan.bpms.length;
  const autoTracks = melodicTracks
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
            notes, and phrase notes become star power. Tempo comes from the MIDI itself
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
                    {track.instrument === "vocals"
                      ? `${track.counts.Expert} lyric events`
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
            Turns played pitches into five-fret notes, the way a Guitar Pro tab is imported:
            density and chord limits, lane motion that follows the melody, long notes become
            sustains, and lower difficulties are reduced from the result. Pick the tracks and the
            instrument each one lands on.
          </p>

          {melodicTracks.length === 0 ? (
            <p className="warning">
              This MIDI only has drum-channel notes. Import it as a Rock Band chart, or chart the
              drums by hand.
            </p>
          ) : (
            <ul className="midi-track-list">
              {melodicTracks.map((track) => {
                const entry = autoSelection[track.index];
                const enabled = Boolean(entry?.enabled);
                return (
                  <li
                    key={track.index}
                    className={`midi-track ${enabled ? "is-selected" : ""}`}
                  >
                    <label className="midi-track-main">
                      <input type="checkbox" checked={enabled} onChange={() => toggleAuto(track.index)} />
                      <span className="midi-track-name">
                        {track.name}
                        <span className="midi-track-map is-muted">{track.noteCount} notes</span>
                      </span>
                    </label>
                    <select
                      className="input compact"
                      value={entry?.instrument ?? "guitar"}
                      disabled={!enabled}
                      onChange={(event) => setAutoInstrument(track.index, event.target.value as InstrumentId)}
                    >
                      {GUITAR_INSTRUMENTS.map((id) => (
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
              Expert is charted directly · Hard, Medium and Easy are reduced from it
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
