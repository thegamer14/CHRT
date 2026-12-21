import {
  DIFFICULTIES,
  INSTRUMENTS,
  INSTRUMENT_GROUPS,
  difficultiesFor,
  findTrack,
  instrumentsInGroup,
  isHarmonyInstrument,
  supportsReduction,
} from "../core/types";
import type { Chart, Difficulty, InstrumentId, Track } from "../core/types";
import {
  countLyricWords,
  countLyricWordsInEvents,
  lyricLines,
  lyricLinesFromEvents,
} from "../core/lyrics";
import { Button } from "./ui";

export interface SidebarProps {
  chart: Chart;
  instrument: InstrumentId;
  difficulty: Difficulty;
  track: Track;
  onInstrumentChange(instrument: InstrumentId): void;
  onDifficultyChange(difficulty: Difficulty): void;
  onReduceFromExpert(): void;
  onClearTrack(): void;
  onSuggestStarPower(): void;
  onClearStarPowerSkips(): void;
}

function trackStats(track: Track) {
  let chords = 0;
  let sustains = 0;
  let tick = -1;
  let sameTick = 0;
  for (const note of track.notes) {
    if (note.tick === tick) sameTick += 1;
    else {
      if (sameTick > 1) chords += 1;
      sameTick = 1;
      tick = note.tick;
    }
    if (note.length > 0) sustains += 1;
  }
  if (sameTick > 1) chords += 1;
  return {
    notes: track.notes.length,
    chords,
    sustains,
    phrases: track.phrases.filter((phrase) => phrase.kind === "starpower").length,
  };
}

export function Sidebar(props: SidebarProps) {
  const stats = trackStats(props.track);
  const skipCount = props.track.starPowerSkips?.length ?? 0;
  const def = INSTRUMENTS[props.instrument];
  const harmony = isHarmonyInstrument(props.instrument);
  const lyrics = lyricLines(props.chart);
  const lyricWordCount = countLyricWords(props.chart);
  const harmonyLines = harmony ? lyricLinesFromEvents(props.track.events) : [];
  const harmonyWords = harmony ? countLyricWordsInEvents(props.track.events) : 0;

  const counts = Object.fromEntries(
    difficultiesFor(props.instrument).map((difficulty) => [
      difficulty,
      findTrack(props.chart, props.instrument, difficulty)?.notes.length ?? 0,
    ]),
  ) as Partial<Record<Difficulty, number>>;

  const expertNotes = findTrack(props.chart, props.instrument, "Expert")?.notes.length ?? 0;

  return (
    <aside className="sidebar">
      <section className="panel">
        <h3 className="panel-title">Instrument</h3>
        <div className="instrument-list">
          {INSTRUMENT_GROUPS.map((group) => {
            const ids = instrumentsInGroup(group.id);
            if (!ids.length) return null;
            return (
              <div className="instrument-group" key={group.id}>
                <p className="instrument-group-label">{group.label}</p>
                {ids.map((id) => {
                  const instrument = INSTRUMENTS[id];
                  const partTrack = findTrack(props.chart, id, "Expert");
                  const total = id === "vocals"
                    ? lyricWordCount || (partTrack?.notes.length ?? 0)
                    : instrument.hasNotes
                      ? difficultiesFor(id).reduce(
                          (sum, difficulty) =>
                            sum + (findTrack(props.chart, id, difficulty)?.notes.length ?? 0),
                          0,
                        )
                      : (partTrack?.notes.length ?? 0) ||
                        countLyricWordsInEvents(partTrack?.events ?? []);
                  return (
                    <button
                      key={id}
                      className={`instrument-btn ${props.instrument === id ? "is-active" : ""}`}
                      onClick={() => props.onInstrumentChange(id)}
                    >
                      <span className="instrument-swatch" data-instrument={id} />
                      <span className="instrument-name">{instrument.name}</span>
                      <span className="instrument-count">{total || "—"}</span>
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
      </section>

      {def.hasNotes ? (
        <section className="panel">
          <h3 className="panel-title">Difficulty</h3>
          <div className="difficulty-list">
            {[...DIFFICULTIES].reverse().map((difficulty) => (
              <button
                key={difficulty}
                className={`difficulty-btn ${props.difficulty === difficulty ? "is-active" : ""}`}
                onClick={() => props.onDifficultyChange(difficulty)}
              >
                <span>{difficulty}</span>
                <span className={`count-pill ${counts[difficulty] ? "" : "is-empty"}`}>
                  {counts[difficulty] ?? 0}
                </span>
              </button>
            ))}
          </div>
        </section>
      ) : (
        <section className="panel">
          <h3 className="panel-title">{props.instrument === "vocals" ? "Vocals" : "Harmony"}</h3>
          <p className="panel-note">
            {props.instrument === "vocals"
              ? "Lead lyrics are song-wide, so there are no difficulty tracks. Add lines in the Lyrics tab or import a .mid / TTML file. Vocal pitch notes show in the Piano row under the lyrics and export in notes.mid."
              : "Harmony parts export to notes.mid as HARM1–HARM3 next to PART VOCALS. Their pitch notes show in the Piano row. Lead lyrics live in the Lyrics tab; auto-chart a score or MIDI with backing vocals to create or refresh the harmonies."}
          </p>
        </section>
      )}

      <section className="panel">
        <h3 className="panel-title">This chart</h3>
        {def.hasNotes ? (
          <dl className="stat-grid">
            <div>
              <dt>Notes</dt>
              <dd>{stats.notes}</dd>
            </div>
            <div>
              <dt>Chords</dt>
              <dd>{stats.chords}</dd>
            </div>
            <div>
              <dt>Sustains</dt>
              <dd>{stats.sustains}</dd>
            </div>
            <div>
              <dt>SP phrases</dt>
              <dd>{stats.phrases}</dd>
            </div>
          </dl>
        ) : harmony ? (
          <dl className="stat-grid">
            <div>
              <dt>Notes</dt>
              <dd>{props.track.notes.length}</dd>
            </div>
            <div>
              <dt>Lines</dt>
              <dd>{harmonyLines.length}</dd>
            </div>
            <div>
              <dt>Words</dt>
              <dd>{harmonyWords}</dd>
            </div>
          </dl>
        ) : (
          <dl className="stat-grid">
            <div>
              <dt>Notes</dt>
              <dd>{props.track.notes.length}</dd>
            </div>
            <div>
              <dt>Lines</dt>
              <dd>{lyrics.length}</dd>
            </div>
            <div>
              <dt>Words</dt>
              <dd>{lyricWordCount}</dd>
            </div>
          </dl>
        )}
        {def.hasNotes && (props.track.notes.length > 0 || skipCount > 0) && (
          <div className="sidebar-actions">
            {props.track.notes.length > 0 && (
              <Button variant="subtle" onClick={props.onSuggestStarPower} className="full-width">
                Suggest star power
              </Button>
            )}
            {skipCount > 0 && (
              <Button
                variant="ghost"
                onClick={props.onClearStarPowerSkips}
                className="full-width"
                title="Let Suggest star power use the spots you deleted phrases from again"
              >
                Reconsider {skipCount} deleted SP spot{skipCount === 1 ? "" : "s"}
              </Button>
            )}
            <Button variant="ghost" onClick={props.onClearTrack} className="full-width">
              Clear this difficulty
            </Button>
          </div>
        )}
      </section>

      {supportsReduction(props.instrument) && props.difficulty !== "Expert" && (
        <section className="panel">
          <h3 className="panel-title">Difficulty tools</h3>
          <p className="panel-note">
            Builds this difficulty from {INSTRUMENTS[props.instrument].name}&nbsp;Expert using the
            documented reductions (thinning, capped chords, fewer lanes or a 17-key fold).
          </p>
          <Button
            className="full-width"
            onClick={props.onReduceFromExpert}
            disabled={expertNotes === 0}
            title={expertNotes === 0 ? `Chart ${INSTRUMENTS[props.instrument].name} Expert first` : undefined}
          >
            Reduce Expert → {props.difficulty}
          </Button>
        </section>
      )}

      {props.instrument === "drums" && (
        <section className="panel">
          <h3 className="panel-title">Drums</h3>
          <p className="panel-note">
            Kick, snare, hi-hat, tom and crash lanes. Select a yellow/blue/green note and hit
            Cymbal in the inspector to mark a cymbal. Double kick is available on kick notes.
          </p>
        </section>
      )}

      {props.instrument.startsWith("ghl") && (
        <section className="panel">
          <h3 className="panel-title">6-fret</h3>
          <p className="panel-note">
            Three white and three black lanes plus open notes. Keys 1–6 place them left to right;
            <code> O</code> toggles the open note.
          </p>
        </section>
      )}

      {props.instrument === "proKeys" && (
        <section className="panel">
          <h3 className="panel-title">Pro Keys</h3>
          <p className="panel-note">
            25 keys from C2 to C4, coloured in Rock Band's five keyboard sections (red, yellow,
            blue, green, orange). Click lanes to drop notes; keys 1–6 place the lowest keys.
            Exports to notes.mid as PART REAL_KEYS_X/H/M/E with lane shifts on Expert and Hard.
          </p>
        </section>
      )}

      <section className="panel panel-quiet">
        <h3 className="panel-title">Tips</h3>
        <ul className="tip-list">
          <li>Click a lane to drop a note, drag to move it.</li>
          <li>Drag a sustain's right edge to resize it.</li>
          <li>Drag in the star power strip to draw a phrase.</li>
          <li>Space plays audio; Ctrl+wheel zooms.</li>
        </ul>
      </section>
    </aside>
  );
}
