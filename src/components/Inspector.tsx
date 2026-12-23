import { useEffect, useState } from "react";
import { formatBpm, formatTime, type Timing } from "../core/timing";
import type { Chart, InstrumentId, Note, SongMeta, Track } from "../core/types";
import { INSTRUMENTS, VOCAL_MIN_PITCH, isVocalPartInstrument, pitchLabel } from "../core/types";
import { chartInstrumentsWithNotes } from "../audio/align";
import { displayLyricLine, lyricLines, type LyricLine } from "../core/lyrics";
import { Button } from "./ui";

type Tab = "song" | "tempo" | "sections" | "lyrics";

export interface InspectorProps {
  chart: Chart;
  track: Track;
  timing: Timing;
  playheadTick: number;
  selectedNotes: Note[];
  songLength: number;
  onMetaChange(patch: Partial<SongMeta>): void;
  onOffsetChangeMs(ms: number): void;
  onAutoAlign(instrument: InstrumentId): void;
  alignBusy: boolean;
  onBpmChange(tick: number, bpm: number): void;
  onBpmRemove(tick: number): void;
  onBpmAdd(): void;
  onDetectTempo(): void;
  onMapTempo(): void;
  hasAudio: boolean;
  onTimeSigAdd(numerator: number, denominator: number): void;
  onTimeSigRemove(tick: number): void;
  onSectionAdd(text: string): void;
  onSectionRename(id: string, text: string): void;
  onSectionDelete(id: string): void;
  onSeek(tick: number): void;
  onSetPreviewStart(): void;
  onSetPreviewEnd(): void;
  onNoteForce(force: "hopo" | "tap" | null): void;
  onToggleCymbal(): void;
  onToggleDoubleKick(): void;
  onNoteDynamic(dynamic: "accent" | "ghost" | null): void;
  onMakeOpen(): void;
  onDeleteSelection(): void;
  onImportAudio(): void;
  onRemoveAudio(): void;
  onLyricLineText(line: LyricLine, text: string): void;
  onLyricAdd(text: string): void;
  onLyricDelete(line: LyricLine): void;
  onLyricSeek(tick: number): void;
  onImportLyrics(): void;
  onLookupSong(): void;
  onLookupLyrics(): void;
  lookupBusy: boolean;
  coverUrl: string | null;
  audioName: string;
}

function NumberInput({
  value,
  onCommit,
  step = 1,
  min,
  max,
  suffix,
}: {
  value: number;
  onCommit(value: number): void;
  step?: number;
  min?: number;
  max?: number;
  suffix?: string;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => {
    setText(Number.isFinite(value) ? String(Math.round(value * 1000) / 1000) : "");
  }, [value]);

  const commit = () => {
    const parsed = Number.parseFloat(text);
    if (!Number.isFinite(parsed)) {
      setText(String(value));
      return;
    }
    const clamped = Math.min(max ?? Number.POSITIVE_INFINITY, Math.max(min ?? -Infinity, parsed));
    onCommit(clamped);
    setText(String(Math.round(clamped * 1000) / 1000));
  };

  return (
    <span className="number-input">
      <input
        className="input mono"
        value={text}
        step={step}
        onChange={(event) => setText(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            commit();
            (event.target as HTMLInputElement).blur();
          }
        }}
      />
      {suffix && <span className="input-suffix">{suffix}</span>}
    </span>
  );
}

export function Inspector(props: InspectorProps) {
  const [tab, setTab] = useState<Tab>("song");
  const [newSection, setNewSection] = useState("");
  const [newLyric, setNewLyric] = useState("");
  const [sigNumerator, setSigNumerator] = useState(4);
  const [sigDenominator, setSigDenominator] = useState(4);
  const [alignTarget, setAlignTarget] = useState<InstrumentId | null>(null);

  const alignOptions = chartInstrumentsWithNotes(props.chart);
  const activeAlignTarget =
    alignOptions.find((option) => option.instrument === alignTarget)?.instrument ??
    alignOptions.find((option) => option.instrument === props.track.instrument)?.instrument ??
    alignOptions[0]?.instrument ??
    null;
  const alignDisabled = !props.hasAudio || !activeAlignTarget || props.alignBusy;
  const sections = props.chart.events.filter((event) => /^section\s+/i.test(event.text));
  const lyrics = lyricLines(props.chart);
  const playheadBpm = props.timing.bpmAtTick(props.playheadTick);

  return (
    <aside className="inspector">
      <div className="tabs">
        {(["song", "tempo", "sections", "lyrics"] as Tab[]).map((id) => (
          <button
            key={id}
            className={`tab ${tab === id ? "is-active" : ""}`}
            onClick={() => setTab(id)}
          >
            {id === "song" ? "Song" : id === "tempo" ? "Tempo" : id === "sections" ? "Sections" : "Lyrics"}
          </button>
        ))}
      </div>

      <div className="inspector-body">
        {tab === "song" && (
          <>
            <div className="inspector-section">
              <h4>Metadata</h4>
              <label className="stack-field">
                <span>Title</span>
                <input
                  className="input"
                  value={props.chart.meta.name}
                  onChange={(event) => props.onMetaChange({ name: event.target.value })}
                />
              </label>
              <label className="stack-field">
                <span>Artist</span>
                <input
                  className="input"
                  value={props.chart.meta.artist}
                  onChange={(event) => props.onMetaChange({ artist: event.target.value })}
                />
              </label>
              <div className="field-row">
                <label className="stack-field">
                  <span>Album</span>
                  <input
                    className="input"
                    value={props.chart.meta.album}
                    onChange={(event) => props.onMetaChange({ album: event.target.value })}
                  />
                </label>
                <label className="stack-field narrow">
                  <span>Year</span>
                  <input
                    className="input"
                    value={props.chart.meta.year}
                    onChange={(event) => props.onMetaChange({ year: event.target.value })}
                  />
                </label>
              </div>
              <div className="field-row">
                <label className="stack-field">
                  <span>Genre</span>
                  <input
                    className="input"
                    value={props.chart.meta.genre}
                    onChange={(event) => props.onMetaChange({ genre: event.target.value })}
                  />
                </label>
                <label className="stack-field">
                  <span>Charter</span>
                  <input
                    className="input"
                    value={props.chart.meta.charter}
                    onChange={(event) => props.onMetaChange({ charter: event.target.value })}
                  />
                </label>
              </div>
              <div className="lookup-row">
                <Button variant="subtle" onClick={props.onLookupSong} disabled={props.lookupBusy}>
                  {props.lookupBusy ? "Searching…" : "Search MusicBrainz"}
                </Button>
                {props.coverUrl && (
                  <img className="cover-thumb" src={props.coverUrl} alt="Album art" />
                )}
              </div>
              <p className="panel-note">
                Finds the album and year, and fetches <code>album.png</code> for the export.
              </p>
            </div>

            <div className="inspector-section">
              <h4>Audio sync</h4>
              <div className="offset-row">
                <select
                  className="input"
                  aria-label="Instrument to align"
                  value={activeAlignTarget ?? ""}
                  onChange={(event) => setAlignTarget(event.target.value as InstrumentId)}
                  disabled={!props.hasAudio || !activeAlignTarget || props.alignBusy}
                  title={props.hasAudio ? undefined : "Import the song audio first"}
                >
                  {alignOptions.length === 0 && <option value="">No instrument notes yet</option>}
                  {alignOptions.map((option) => (
                    <option key={option.instrument} value={option.instrument}>
                      {INSTRUMENTS[option.instrument].name}
                    </option>
                  ))}
                </select>
                <Button
                  variant="subtle"
                  onClick={() => activeAlignTarget && props.onAutoAlign(activeAlignTarget)}
                  disabled={alignDisabled}
                  title={
                    props.hasAudio
                      ? "Moves the offset so this part's notes line up with the audio"
                      : "Import the song audio first"
                  }
                >
                  {props.alignBusy ? "Aligning…" : "Auto align"}
                </Button>
              </div>
              <p className="panel-note">
                Auto align moves the offset so the chosen part's notes land on the audio onsets. Check
                the waveform, or pick another part, if the match looks wrong.
              </p>
              <div className="offset-row">
                <NumberInput
                  value={props.chart.meta.offset * 1000}
                  min={-20000}
                  max={20000}
                  step={1}
                  suffix="ms"
                  onCommit={(value) => props.onOffsetChangeMs(value)}
                />
                <Button variant="subtle" onClick={() => props.onOffsetChangeMs(props.chart.meta.offset * 1000 - 10)}>
                  −10
                </Button>
                <Button variant="subtle" onClick={() => props.onOffsetChangeMs(props.chart.meta.offset * 1000 + 10)}>
                  +10
                </Button>
              </div>
              <p className="panel-note">
                Positive values start the chart later in the audio. Tweak until notes land on the
                waveform.
              </p>
            </div>

            <div className="inspector-section">
              <h4>Preview</h4>
              <div className="preview-row">
                <span className="mono">{formatTime(props.chart.meta.previewStart)}</span>
                <Button variant="subtle" onClick={props.onSetPreviewStart}>
                  Set start
                </Button>
              </div>
              <div className="preview-row">
                <span className="mono">{formatTime(props.chart.meta.previewEnd)}</span>
                <Button variant="subtle" onClick={props.onSetPreviewEnd}>
                  Set end
                </Button>
              </div>
            </div>

            <div className="inspector-section">
              <h4>Audio file</h4>
              <p className="audio-file">{props.audioName || "No audio loaded"}</p>
              <div className="button-row">
                <Button variant="subtle" onClick={props.onImportAudio}>
                  {props.audioName ? "Replace" : "Import audio"}
                </Button>
                {props.audioName && (
                  <Button variant="ghost" onClick={props.onRemoveAudio}>
                    Remove
                  </Button>
                )}
              </div>
            </div>
          </>
        )}

        {tab === "tempo" && (
          <>
            <div className="inspector-section">
              <h4>Tempo map</h4>
              <p className="panel-note">
                {formatBpm(playheadBpm)} BPM at the playhead. BPM changes are written to
                <code> [SyncTrack]</code>.
              </p>
              <Button
                className="full-width"
                variant="subtle"
                onClick={props.onDetectTempo}
                disabled={!props.hasAudio}
                title={props.hasAudio ? undefined : "Import the song audio first"}
              >
                Detect tempo from audio
              </Button>
              <Button
                className="full-width"
                variant="subtle"
                onClick={props.onMapTempo}
                disabled={!props.hasAudio}
                title={
                  props.hasAudio
                    ? "Follows the beat and writes a tempo point wherever the tempo drifts"
                    : "Import the song audio first"
                }
              >
                Map tempo per beat
              </Button>
              <Button className="full-width" onClick={props.onBpmAdd}>
                Add BPM change at playhead
              </Button>
              <ul className="tempo-list">
                {props.chart.bpms.map((point) => (
                  <li key={point.tick} className="tempo-row">
                    <button className="tick-link mono" onClick={() => props.onSeek(point.tick)}>
                      {props.timing.positionLabel(point.tick)}
                    </button>
                    <NumberInput
                      value={point.bpm}
                      min={1}
                      max={1000}
                      step={0.001}
                      onCommit={(value) => props.onBpmChange(point.tick, value)}
                    />
                    <span className="muted mono">{formatTime(props.timing.secondsAtTick(point.tick))}</span>
                    <button
                      className="icon-btn tiny"
                      disabled={point.tick === 0}
                      onClick={() => props.onBpmRemove(point.tick)}
                      title="Remove BPM change"
                    >
                      ✕
                    </button>
                  </li>
                ))}
              </ul>
            </div>

            <div className="inspector-section">
              <h4>Time signatures</h4>
              <ul className="tempo-list">
                {props.chart.timeSigs.map((sig) => (
                  <li key={sig.tick} className="tempo-row">
                    <button className="tick-link mono" onClick={() => props.onSeek(sig.tick)}>
                      {props.timing.positionLabel(sig.tick)}
                    </button>
                    <span className="mono sig-value">
                      {sig.numerator}/{sig.denominator}
                    </span>
                    <span className="muted mono">{formatTime(props.timing.secondsAtTick(sig.tick))}</span>
                    <button
                      className="icon-btn tiny"
                      disabled={sig.tick === 0}
                      onClick={() => props.onTimeSigRemove(sig.tick)}
                      title="Remove time signature"
                    >
                      ✕
                    </button>
                  </li>
                ))}
              </ul>
              <div className="sig-add">
                <input
                  className="input mono narrow"
                  value={sigNumerator}
                  onChange={(event) => setSigNumerator(Number.parseInt(event.target.value, 10) || 1)}
                  aria-label="Numerator"
                />
                <span className="muted">/</span>
                <select
                  className="input narrow"
                  value={sigDenominator}
                  onChange={(event) => setSigDenominator(Number(event.target.value))}
                >
                  {[4, 8, 16].map((value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </select>
                <Button
                  variant="subtle"
                  onClick={() => props.onTimeSigAdd(sigNumerator, sigDenominator)}
                >
                  Add at playhead
                </Button>
              </div>
            </div>
          </>
        )}

        {tab === "sections" && (
          <div className="inspector-section">
            <h4>Practice sections</h4>
            <p className="panel-note">
              Sections export as <code>E "section Name"</code> events. Clone Hero and YARG use them
              for practice mode.
            </p>
            <div className="section-add">
              <input
                className="input"
                placeholder="e.g. Verse 1"
                value={newSection}
                onChange={(event) => setNewSection(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && newSection.trim()) {
                    props.onSectionAdd(newSection.trim());
                    setNewSection("");
                  }
                }}
              />
              <Button
                variant="subtle"
                disabled={!newSection.trim()}
                onClick={() => {
                  props.onSectionAdd(newSection.trim());
                  setNewSection("");
                }}
              >
                Add
              </Button>
            </div>
            <ul className="section-list">
              {sections.map((section) => (
                <li key={section.id} className="section-row">
                  <button className="tick-link mono" onClick={() => props.onSeek(section.tick)}>
                    {props.timing.positionLabel(section.tick)}
                  </button>
                  <input
                    className="input compact"
                    value={section.text.replace(/^section\s+/i, "")}
                    onChange={(event) =>
                      props.onSectionRename(section.id, `section ${event.target.value}`)
                    }
                  />
                  <button
                    className="icon-btn tiny"
                    onClick={() => props.onSectionDelete(section.id)}
                    title="Delete section"
                  >
                    ✕
                  </button>
                </li>
              ))}
              {!sections.length && <li className="empty-row">No sections yet.</li>}
            </ul>
          </div>
        )}

        {tab === "lyrics" && (
          <div className="inspector-section">
            <h4>Lyrics</h4>
            <p className="panel-note">
              One line per phrase. Clone Hero reads <code>lyric</code> events between
              <code> phrase_start</code> and <code>phrase_end</code>; a trailing <code>-</code>
              joins syllables into one word.
            </p>
            <div className="section-add">
              <input
                className="input"
                placeholder="Add a line at the playhead"
                value={newLyric}
                onChange={(event) => setNewLyric(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && newLyric.trim()) {
                    props.onLyricAdd(newLyric.trim());
                    setNewLyric("");
                  }
                }}
              />
              <Button
                variant="subtle"
                disabled={!newLyric.trim()}
                onClick={() => {
                  props.onLyricAdd(newLyric.trim());
                  setNewLyric("");
                }}
              >
                Add
              </Button>
            </div>
            <Button variant="subtle" className="full-width" onClick={props.onImportLyrics}>
              Import TTML / MIDI lyrics
            </Button>
            <Button
              variant="subtle"
              className="full-width"
              onClick={props.onLookupLyrics}
              disabled={props.lookupBusy}
            >
              Find lyrics online
            </Button>
            <ul className="section-list lyric-list">
              {lyrics.map((line) => (
                <li key={line.startId ?? line.words[0]?.id} className="section-row">
                  <button
                    className="tick-link mono"
                    onClick={() => props.onLyricSeek(line.startTick)}
                  >
                    {props.timing.positionLabel(line.startTick)}
                  </button>
                  <LyricTextInput
                    line={line}
                    onCommit={(text) => props.onLyricLineText(line, text)}
                  />
                  <button
                    className="icon-btn tiny"
                    onClick={() => props.onLyricDelete(line)}
                    title="Delete line"
                  >
                    ✕
                  </button>
                </li>
              ))}
              {!lyrics.length && <li className="empty-row">No lyrics yet.</li>}
            </ul>
          </div>
        )}

        {props.selectedNotes.length > 0 && (
          <div className="inspector-section selection-panel">
            <h4>
              Selection <span className="count-pill">{props.selectedNotes.length}</span>
            </h4>
            <p className="panel-note mono">
              {isVocalPartInstrument(props.track.instrument)
                ? [
                    ...new Set(
                      props.selectedNotes.map((note) =>
                        pitchLabel(VOCAL_MIN_PITCH + Math.round(note.type)),
                      ),
                    ),
                  ]
                    .sort()
                    .join(", ")
                : [...new Set(props.selectedNotes.map((note) => note.type))].sort().join(", ")}{" "}
              ·{" "}
              {props.selectedNotes[0].length > 0
                ? `${props.selectedNotes[0].length} tick sustain`
                : "no sustain"}
              {isVocalPartInstrument(props.track.instrument) &&
              props.selectedNotes.some((note) => note.slide)
                ? " · slide (pitch bend)"
                : ""}
            </p>
            <div className="button-row wrap">
              {!isVocalPartInstrument(props.track.instrument) && (
                <>
                  <Button variant="subtle" onClick={() => props.onNoteForce("hopo")}>
                    HOPO
                  </Button>
                  <Button variant="subtle" onClick={() => props.onNoteForce("tap")}>
                    Tap
                  </Button>
                  <Button variant="ghost" onClick={() => props.onNoteForce(null)}>
                    Auto
                  </Button>
                  {props.track.instrument === "drums" && (
                    <Button variant="subtle" onClick={props.onToggleCymbal}>
                      Cymbal
                    </Button>
                  )}
                  {props.track.instrument === "drums" &&
                    props.selectedNotes.some((note) => note.type === 0) && (
                      <Button variant="subtle" onClick={props.onToggleDoubleKick}>
                        Double kick
                      </Button>
                    )}
                  {props.track.instrument === "drums" && (
                    <>
                      <Button variant="subtle" onClick={() => props.onNoteDynamic("accent")}>
                        Accent
                      </Button>
                      <Button variant="subtle" onClick={() => props.onNoteDynamic("ghost")}>
                        Ghost
                      </Button>
                    </>
                  )}
                  {props.track.instrument !== "drums" && (
                    <Button variant="subtle" onClick={props.onMakeOpen}>
                      Open
                    </Button>
                  )}
                </>
              )}
              <Button variant="danger" onClick={props.onDeleteSelection}>
                Delete
              </Button>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}

function LyricTextInput({ line, onCommit }: { line: LyricLine; onCommit(text: string): void }) {
  const text = displayLyricLine(line);
  const [value, setValue] = useState(text);
  useEffect(() => {
    setValue(text);
  }, [text]);

  return (
    <input
      className="input compact"
      value={value}
      placeholder="(empty line)"
      onChange={(event) => setValue(event.target.value)}
      onBlur={() => {
        if (value !== text) onCommit(value);
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          (event.target as HTMLInputElement).blur();
        }
      }}
    />
  );
}
