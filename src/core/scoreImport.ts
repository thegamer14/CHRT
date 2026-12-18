import type { MidiFile, MidiNote, MidiTempo, MidiTextEvent, MidiTimeSig, MidiTrack } from "./midi";
import type { InstrumentId } from "./types";

const QUARTER = 960;

export interface ScoreTrackInfo {
  index: number;
  name: string;
  isPercussion: boolean;
  notes: number;
  instrument: InstrumentId | null;
  lyricCount: number;
}

export interface ScoreLyricLine {
  startTick: number;
  endTick: number;
  words: { tick: number; text: string }[];
}

export interface ScoreImportResult {
  midi: MidiFile;
  title: string;
  artist: string;
  album: string;
  tracks: ScoreTrackInfo[];
  lyricLines: ScoreLyricLine[];
  sections: { tick: number; text: string }[];
  warnings: string[];
}

export function instrumentForName(name: string): InstrumentId | null {
  const value = name.toLowerCase();
  if (/drum|percussion|kit/.test(value)) return "drums";
  if (/vocal|voice|choir|lyric|harmon(y|ies)\b|\bharm ?[1-3]\b|backing|\bbgv\b/.test(value)) return "vocals";
  if (/ghl|6-?fret/.test(value)) {
    if (/bass/.test(value)) return "ghlBass";
    if (/rhythm/.test(value)) return "ghlRhythm";
    return "ghlGuitar";
  }
  if (/^part keys\b/.test(value.trim())) return "keys";
  if (/bass/.test(value)) return "bass";
  if (/rhythm/.test(value)) return "rhythm";
  if (/real[ _-]?keys|pro[ _-]?keys|piano|keyboard|keys?\b|synth|organ/.test(value)) return "proKeys";
  if (/guitar|lead|gtr|git/.test(value)) return "guitar";
  return null;
}

interface AlphaNote {
  realValue: number;
  string: number;
  fret: number;
}

interface AlphaBeat {
  absolutePlaybackStart: number;
  playbackDuration: number;
  lyrics: string[] | null;
  notes: AlphaNote[];
}

interface AlphaMasterBar {
  start: number;
  timeSignatureNumerator: number;
  timeSignatureDenominator: number;
  tempoAutomations: { value: number; ratioPosition: number }[];
  section: { text: string } | null;
}

interface AlphaScore {
  title: string;
  artist: string;
  album: string;
  tempo: number;
  masterBars: AlphaMasterBar[];
  tracks: {
    name: string;
    isPercussion: boolean;
    staves: {
      isStringed: boolean;
      stringTuning?: { tunings: number[] };
      bars: { voices: { beats: AlphaBeat[] }[] }[];
    }[];
  }[];
}

export async function readScoreFile(buffer: ArrayBuffer): Promise<ScoreImportResult> {
  const alphaTab = await import("@coderline/alphatab");
  const score = alphaTab.importer.ScoreLoader.loadScoreFromBytes(
    new Uint8Array(buffer),
    new alphaTab.Settings(),
  ) as unknown as AlphaScore;

  const warnings: string[] = [];

  const tempos: MidiTempo[] = [];
  const timeSigs: MidiTimeSig[] = [];

  score.masterBars.forEach((bar, index) => {
    const next = score.masterBars[index + 1];
    const barLength = next ? Math.max(1, next.start - bar.start) : QUARTER * 4;
    const numerator = bar.timeSignatureNumerator || 4;
    const denominator = bar.timeSignatureDenominator || 4;
    timeSigs.push({ tick: bar.start, numerator, denominator });

    const automations = bar.tempoAutomations ?? [];
    if (!automations.length && index === 0) {
      tempos.push({ tick: 0, usPerQuarter: Math.round(60_000_000 / (score.tempo || 120)) });
    }
    for (const automation of automations) {
      const bpm = automation.value > 0 ? automation.value : score.tempo || 120;
      tempos.push({
        tick: Math.round(bar.start + Math.max(0, Math.min(1, automation.ratioPosition)) * barLength),
        usPerQuarter: Math.round(60_000_000 / bpm),
      });
    }
  });

  const tracks: MidiTrack[] = [];
  const trackInfo: ScoreTrackInfo[] = [];
  const lyricLines: ScoreLyricLine[] = [];
  const sections: { tick: number; text: string }[] = [];

  score.masterBars.forEach((bar) => {
    const text = bar.section?.text?.trim();
    if (text) sections.push({ tick: bar.start, text: `section ${text}` });
  });

  const trackHasLyrics = (track: AlphaScore["tracks"][number]): boolean => {
    for (const staff of track.staves) {
      for (const bar of staff.bars) {
        for (const voice of bar.voices) {
          for (const beat of voice.beats ?? []) {
            if (beat.lyrics?.some((line) => line?.trim())) return true;
          }
        }
      }
    }
    return false;
  };

  score.tracks.forEach((track, index) => {
    const name = track.name?.trim() || `Track ${index + 1}`;
    const guessed = instrumentForName(name);
    const isVocalTrack = !track.isPercussion && (guessed === "vocals" || trackHasLyrics(track));

    if (isVocalTrack) {
      const streams: { order: number; notes: MidiNote[]; texts: MidiTextEvent[]; lyricWords: number }[] = [];
      track.staves.forEach((staff, staffIndex) => {
        const tunings = staff.stringTuning?.tunings ?? [];
        const openPitchFor = (string: number): number | null => {
          if (!tunings.length || string < 1 || string > tunings.length) return null;
          return tunings[tunings.length - string];
        };
        for (const bar of staff.bars) {
          bar.voices.forEach((voice, voiceIndex) => {
            const order = staffIndex * 1000 + voiceIndex;
            for (const beat of voice.beats ?? []) {
              const startTick = Math.max(0, Math.round(beat.absolutePlaybackStart));
              const beatNotes: MidiNote[] = [];
              for (const note of beat.notes ?? []) {
                if (!note || !Number.isFinite(note.realValue) || note.realValue <= 0) continue;
                const openPitch = staff.isStringed ? openPitchFor(note.string) : null;
                const tab =
                  openPitch != null && note.fret >= 0
                    ? { string: note.string, fret: note.fret, openPitch }
                    : undefined;
                beatNotes.push({
                  startTick,
                  endTick: Math.max(
                    startTick + 1,
                    startTick + Math.round(Math.max(1, beat.playbackDuration)),
                  ),
                  pitch: Math.round(note.realValue),
                  velocity: 100,
                  channel: 0,
                  tab,
                });
              }
              const lyric = beat.lyrics?.[0]?.trim();
              if (!beatNotes.length && !lyric) continue;
              let stream = streams.find((entry) => entry.order === order);
              if (!stream) {
                stream = { order, notes: [], texts: [], lyricWords: 0 };
                streams.push(stream);
              }
              stream.notes.push(...beatNotes);
              if (lyric) {
                stream.texts.push({ tick: startTick, text: lyric, kind: "lyric" });
                stream.lyricWords += 1;
              }
            }
          });
        }
      });
      const active = streams
        .filter((stream) => stream.notes.length > 0 || stream.lyricWords > 0)
        .sort((a, b) => a.order - b.order);
      if (!active.length) {
        tracks.push({ index: tracks.length, name, notes: [], programs: new Set(), texts: [] });
        trackInfo.push({
          index: tracks.length - 1,
          name,
          isPercussion: false,
          notes: 0,
          instrument: "vocals",
          lyricCount: 0,
        });
        return;
      }
      active.forEach((stream, streamIndex) => {
        const streamName = active.length > 1 ? `${name} ${streamIndex + 1}` : name;
        stream.notes.sort((a, b) => a.startTick - b.startTick);
        const lyricCount = stream.texts.filter(
          (event) => event.kind === "lyric" && event.text.trim(),
        ).length;
        tracks.push({
          index: tracks.length,
          name: streamName,
          notes: stream.notes,
          programs: new Set(),
          texts: stream.texts,
        });
        trackInfo.push({
          index: tracks.length - 1,
          name: streamName,
          isPercussion: false,
          notes: stream.notes.length,
          instrument: "vocals",
          lyricCount,
        });
      });
      return;
    }

    const notes: MidiNote[] = [];
    const texts: MidiTextEvent[] = [];
    let currentLine: ScoreLyricLine | null = null;

    for (const staff of track.staves) {
      let barIndex = 0;
      const tunings = staff.stringTuning?.tunings ?? [];
      const openPitchFor = (string: number): number | null => {
        if (!tunings.length || string < 1 || string > tunings.length) return null;
        return tunings[tunings.length - string];
      };
      for (const bar of staff.bars) {
        const barStart = score.masterBars[barIndex]?.start ?? 0;
        const barEnd =
          score.masterBars[barIndex + 1]?.start ??
          barStart + (score.masterBars[barIndex]?.timeSignatureNumerator ?? 4) * QUARTER;

        for (const voice of bar.voices) {
          for (const beat of voice.beats ?? []) {
            for (const note of beat.notes ?? []) {
              if (!note || !Number.isFinite(note.realValue) || note.realValue <= 0) continue;
              const openPitch = staff.isStringed ? openPitchFor(note.string) : null;
              const tab =
                openPitch != null && note.fret >= 0
                  ? { string: note.string, fret: note.fret, openPitch }
                  : undefined;
              const startTick = Math.max(0, Math.round(beat.absolutePlaybackStart));
              notes.push({
                startTick,
                endTick: Math.max(
                  startTick + 1,
                  startTick + Math.round(Math.max(1, beat.playbackDuration)),
                ),
                pitch: Math.round(note.realValue),
                velocity: 100,
                channel: track.isPercussion ? 9 : 0,
                tab,
              });
            }

            const lyric = beat.lyrics?.[0]?.trim();
            if (!lyric) continue;
            const lyricTick = Math.max(0, Math.round(beat.absolutePlaybackStart));
            texts.push({ tick: lyricTick, text: lyric, kind: "lyric" });
            if (!currentLine) {
              currentLine = { startTick: lyricTick, endTick: barEnd, words: [] };
            }
            currentLine.words.push({ tick: lyricTick, text: `${lyric} ` });
            currentLine.endTick = Math.max(currentLine.endTick, lyricTick + QUARTER / 2);
            if (lyricTick >= barEnd - 1) {
              lyricLines.push(currentLine);
              currentLine = null;
            }
          }
        }
        barIndex += 1;
        if (currentLine) {
          lyricLines.push(currentLine);
          currentLine = null;
        }
      }
    }

    notes.sort((a, b) => a.startTick - b.startTick);
    const instrument = guessed;
    const lyricCount = texts.filter((event) => event.kind === "lyric" && event.text.trim()).length;
    tracks.push({ index: tracks.length, name, notes, programs: new Set(), texts });
    trackInfo.push({
      index: tracks.length - 1,
      name,
      isPercussion: track.isPercussion,
      notes: notes.length,
      instrument: track.isPercussion ? "drums" : instrument,
      lyricCount,
    });
  });

  if (!tracks.some((track) => track.notes.length)) {
    throw new Error("That score has no notes to import.");
  }

  const midi: MidiFile = {
    ppq: QUARTER,
    tempos: tempos.length ? tempos : [{ tick: 0, usPerQuarter: 500000 }],
    timeSigs: timeSigs.length ? timeSigs : [{ tick: 0, numerator: 4, denominator: 4 }],
    tracks,
  };

  return {
    midi,
    title: score.title || "",
    artist: score.artist || "",
    album: score.album || "",
    tracks: trackInfo,
    lyricLines,
    sections,
    warnings,
  };
}

export function isScoreFile(path: string): boolean {
  return /\.(gp3|gp4|gp5|gpx|gp|gpdp|musicxml|mxl)$/i.test(path);
}
