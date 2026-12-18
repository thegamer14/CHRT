import { autoChartTrackSet } from "./autochart";
import { midiTempoToBpm, type MidiFile, type MidiNote, type MidiTrack } from "./midi";
import { sortChartEventList, sortChartEvents } from "./lyrics";
import { normalizeBpms, normalizeTimeSigs } from "./timing";
import {
  INSTRUMENTS,
  PRO_KEYS_MAX_PITCH,
  PRO_KEYS_MIN_PITCH,
  VOCAL_MAX_PITCH,
  VOCAL_MIN_PITCH,
  ensureTrack,
  isHarmonyInstrument,
  isVocalPartInstrument,
  type BpmPoint,
  type Chart,
  type Difficulty,
  type InstrumentId,
  type Note,
  type TimeSigPoint,
  type Track,
  uid,
} from "./types";

const TRACK_ALIASES: Record<string, InstrumentId> = {
  "part guitar": "guitar",
  "t1 gems": "guitar",
  "part bass": "bass",
  "part rhythm": "rhythm",
  "part keys": "keys",
  "part real_keys_x": "proKeys",
  "part real_keys_h": "proKeys",
  "part real_keys_m": "proKeys",
  "part real_keys_e": "proKeys",
  "part guitar ghl": "ghlGuitar",
  "part bass ghl": "ghlBass",
  "part rhythm ghl": "ghlRhythm",
  "part drums": "drums",
  "part drum": "drums",
  "part real_drums_ps": "drums",
  "part vocals": "vocals",
  "harm1": "harm1",
  "harm2": "harm2",
  "harm3": "harm3",
  "part harm1": "harm1",
  "part harm2": "harm2",
  "part harm3": "harm3",
};

const PRO_KEYS_TRACK_DIFFICULTY: Record<string, Difficulty> = {
  "part real_keys_x": "Expert",
  "part real_keys_h": "Hard",
  "part real_keys_m": "Medium",
  "part real_keys_e": "Easy",
};

const IGNORED_TRACKS = [
  "part guitar coop",
  "part real_keys_anim_lh",
  "part real_keys_anim_rh",
  "part keys_anim_rh",
  "part real_guitar",
  "part real_guitar_22",
  "part real_bass",
  "part real_bass_22",
  "part elite_drums",
  "part drums_2x",
  "part keys_anim_lh",
];

const DIFFICULTY_BY_INDEX: Difficulty[] = ["Easy", "Medium", "Hard", "Expert"];

export interface MidiChartTrack {
  trackIndex: number;
  trackName: string;
  instrument: InstrumentId | null;
  difficulty?: Difficulty;
  counts: Record<Difficulty, number>;
  total: number;
  importable: boolean;
  reason?: string;
  lyricCount?: number;
}

export interface MidiChartScan {
  file: MidiFile;
  tracks: MidiChartTrack[];
  bpms: BpmPoint[];
  timeSigs: TimeSigPoint[];
  sections: number;
  lyricEvents: number;
  warnings: string[];
  enhancedOpens: boolean;
}

export interface MidiChartOptions {
  trackIndexes: number[];
  includeLyrics?: boolean;
  includeSections?: boolean;
  includeStarPower?: boolean;
  resolution?: number;
}

export interface MidiChartResult {
  chart: Chart;
  warnings: string[];
  lyrics: number;
}

function normalizeName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

function scanTrack(track: MidiTrack, enhancedOpens: boolean): MidiChartTrack {
  const name = normalizeName(track.name);
  const instrument = TRACK_ALIASES[name] ?? null;
  const counts: Record<Difficulty, number> = { Easy: 0, Medium: 0, Hard: 0, Expert: 0 };

  if (instrument && isVocalPartInstrument(instrument)) {
    const lyricCount = track.texts.filter(
      (event) => event.kind === "lyric" && event.text.trim(),
    ).length;
    const vocalNoteCount = track.notes.filter(
      (note) =>
        note.channel !== 9 && note.pitch >= VOCAL_MIN_PITCH && note.pitch <= VOCAL_MAX_PITCH,
    ).length;
    counts.Expert = vocalNoteCount;
    return {
      trackIndex: track.index,
      trackName: track.name || "(unnamed track)",
      instrument,
      counts,
      total: Math.max(vocalNoteCount, lyricCount),
      importable: true,
      lyricCount,
    };
  }

  if (instrument === "proKeys") {
    const difficulty = PRO_KEYS_TRACK_DIFFICULTY[name] ?? "Expert";
    const keyCount = track.notes.filter(isProKeysNote).length;
    counts[difficulty] = keyCount;
    return {
      trackIndex: track.index,
      trackName: track.name || "(unnamed track)",
      instrument,
      difficulty,
      counts,
      total: keyCount,
      importable: true,
    };
  }

  if (!instrument) {
    const ignored = IGNORED_TRACKS.includes(name);
    return {
      trackIndex: track.index,
      trackName: track.name || "(unnamed track)",
      instrument: null,
      counts,
      total: 0,
      importable: false,
      reason: ignored ? "Rock Band legacy track — not used by Clone Hero" : "Not a chart track",
    };
  }

  for (const note of track.notes) {
    const band = difficultyBand(note.pitch, instrument);
    if (!band) continue;
    if (band.lane === "open" && !enhancedOpens && !instrument.startsWith("ghl")) continue;
    counts[band.difficulty] += 1;
  }

  return {
    trackIndex: track.index,
    trackName: track.name || "(unnamed track)",
    instrument,
    counts,
    total: counts.Easy + counts.Medium + counts.Hard + counts.Expert,
    importable: true,
  };
}

function isProKeysNote(note: MidiNote): boolean {
  return (
    note.channel !== 9 && note.pitch >= PRO_KEYS_MIN_PITCH && note.pitch <= PRO_KEYS_MAX_PITCH
  );
}

interface BandHit {
  difficulty: Difficulty;
  lane: number | "open" | "doubleKick" | "greenTom";
}

export function difficultyBand(pitch: number, instrument: InstrumentId): BandHit | null {
  if (instrument.startsWith("ghl")) {
    for (let index = 3; index >= 0; index--) {
      const base = 59 + index * 12;
      if (pitch === base - 1) return { difficulty: DIFFICULTY_BY_INDEX[index], lane: "open" };
      if (pitch >= base && pitch <= base + 5) {
        const lane = [0, 1, 2, 3, 4, 8][pitch - base];
        return { difficulty: DIFFICULTY_BY_INDEX[index], lane };
      }
    }
    return null;
  }

  if (instrument === "drums") {
    for (let index = 3; index >= 0; index--) {
      const base = 60 + index * 12;
      if (pitch === base - 1) return { difficulty: DIFFICULTY_BY_INDEX[index], lane: "doubleKick" };
      if (pitch >= base && pitch <= base + 4) {
        return { difficulty: DIFFICULTY_BY_INDEX[index], lane: pitch - base };
      }
      if (pitch === base + 5) return { difficulty: DIFFICULTY_BY_INDEX[index], lane: "greenTom" };
    }
    return null;
  }

  for (let index = 3; index >= 0; index--) {
    const base = 60 + index * 12;
    if (pitch === base - 1) return { difficulty: DIFFICULTY_BY_INDEX[index], lane: "open" };
    if (pitch >= base && pitch <= base + 4) {
      return { difficulty: DIFFICULTY_BY_INDEX[index], lane: pitch - base };
    }
  }
  return null;
}

function toTicks(midiTick: number, ppq: number, resolution: number): number {
  return Math.max(0, Math.round((midiTick * resolution) / ppq));
}

export function scanMidiForChart(file: MidiFile): MidiChartScan {
  const warnings: string[] = [];
  const texts = file.tracks.flatMap((track) => track.texts);
  const enhancedOpens = texts.some((event) => /^enhanced_opens$/i.test(event.text.trim()));

  const tracks = file.tracks.map((track) => scanTrack(track, enhancedOpens));
  const seen = new Set<string>();
  for (const entry of tracks) {
    if (!entry.instrument || !entry.importable) continue;
    const key =
      entry.instrument === "proKeys" ? `proKeys:${entry.difficulty}` : entry.instrument;
    if (seen.has(key)) {
      entry.importable = false;
      entry.reason = "Duplicate track — the first one wins";
    } else {
      seen.add(key);
    }
  }

  const bpms = normalizeBpms(
    file.tempos.length
      ? file.tempos.map((tempo) => ({ tick: tempo.tick, bpm: midiTempoToBpm(tempo.usPerQuarter) }))
      : [{ tick: 0, bpm: 120 }],
  );
  const timeSigs = normalizeTimeSigs(
    file.timeSigs.length
      ? file.timeSigs.map((sig) => ({
          tick: sig.tick,
          numerator: sig.numerator,
          denominator: sig.denominator,
        }))
      : [{ tick: 0, numerator: 4, denominator: 4 }],
  );

  const sections = texts.filter((event) => /^section\s+/i.test(event.text)).length;
  const lyricEvents = file.tracks
    .filter((track) => normalizeName(track.name) === "part vocals")
    .flatMap((track) => track.texts)
    .filter((event) => event.kind === "lyric").length;

  if (!tracks.some((entry) => entry.total > 0 && entry.importable)) {
    warnings.push("No playable instrument notes were found in this MIDI.");
  }

  return { file, tracks, bpms, timeSigs, sections, lyricEvents, warnings, enhancedOpens };
}

function spansOf(notes: MidiNote[], pitch: number): { start: number; end: number }[] {
  return notes
    .filter((note) => note.pitch === pitch)
    .map((note) => ({ start: note.startTick, end: Math.max(note.startTick, note.endTick) }))
    .sort((a, b) => a.start - b.start);
}

export function buildChartFromMidi(file: MidiFile, options: MidiChartOptions): MidiChartResult {
  const resolution = options.resolution ?? 192;
  const ppq = file.ppq || 480;
  const warnings: string[] = [];
  const scan = scanMidiForChart(file);

  const chart: Chart = {
    meta: {
      name: "",
      artist: "",
      album: "",
      genre: "",
      year: "",
      charter: "",
      offset: 0,
      previewStart: 0,
      previewEnd: 0,
    },
    resolution,
    bpms: normalizeBpms(
      scan.bpms.map((point) => ({ tick: toTicks(point.tick, ppq, resolution), bpm: point.bpm })),
    ),
    timeSigs: normalizeTimeSigs(
      scan.timeSigs.map((sig) => ({
        tick: toTicks(sig.tick, ppq, resolution),
        numerator: sig.numerator,
        denominator: sig.denominator,
      })),
    ),
    events: [],
    tracks: [],
  };

  const globalTexts = file.tracks.flatMap((track) => track.texts);
  if (options.includeSections !== false) {
    for (const event of globalTexts) {
      const text = event.text.trim();
      if (/^section\s+/i.test(text) || /^(coda|end)$/i.test(text)) {
        chart.events.push({
          id: uid("e"),
          tick: toTicks(event.tick, ppq, resolution),
          text,
        });
      }
    }
  }

  const selected = new Set(options.trackIndexes);
  const consumed = new Set<string>();
  const vocalTrackIndexes: number[] = [];

  for (const track of file.tracks) {
    if (!selected.has(track.index)) continue;
    const scanEntry = scan.tracks.find((entry) => entry.trackIndex === track.index);
    const instrument = scanEntry?.instrument ?? null;
    if (!instrument || !scanEntry?.importable) {
      warnings.push(`Skipped "${scanEntry?.trackName ?? track.name}": ${scanEntry?.reason ?? "unrecognised track"}.`);
      continue;
    }
    const consumedKey =
      instrument === "proKeys" ? `proKeys:${scanEntry.difficulty}` : instrument;
    if (consumed.has(consumedKey)) continue;
    consumed.add(consumedKey);

    if (instrument === "proKeys") {
      importProKeysTrack(chart, track, scanEntry.difficulty ?? "Expert", { ppq, resolution });
      continue;
    }

    if (isVocalPartInstrument(instrument)) {
      vocalTrackIndexes.push(track.index);
      continue;
    }

    importInstrumentTrack(chart, track, instrument, scan.enhancedOpens, {
      ppq,
      resolution,
      starPower: options.includeStarPower !== false,
      warnings,
    });
  }

  if (vocalTrackIndexes.length) {
    const vocalSet = autoChartTrackSet(
      file,
      vocalTrackIndexes.map((trackIndex) => ({ trackIndex, instrument: "vocals" as InstrumentId })),
      { resolution, target: "Expert" },
    );
    const keepLyrics = options.includeLyrics !== false;
    for (const entry of vocalSet.tracks) {
      const events = keepLyrics
        ? entry.events
        : entry.events.filter((event) => !/^lyric\s/i.test(event.text));
      if (entry.instrument === "vocals") {
        if (events.length) {
          chart.events.push(...events.map((event) => ({ ...event, id: uid("e") })));
        }
        if (entry.notes.length) {
          ensureTrack(chart, "vocals", "Expert").notes = entry.notes.map((note) => ({
            ...note,
            id: uid(),
          }));
        }
      } else if (isHarmonyInstrument(entry.instrument)) {
        const target = ensureTrack(chart, entry.instrument, "Expert");
        target.notes = entry.notes.map((note) => ({ ...note, id: uid() }));
        target.events = sortChartEventList(events.map((event) => ({ ...event, id: uid("e") })));
      }
    }
    sortChartEvents(chart);
  }

  if (!chart.tracks.some((entry) => entry.notes.length)) {
    warnings.push("The selected tracks produced no playable notes.");
  }

  return { chart, warnings, lyrics: chart.events.filter((event) => /^lyric\s/i.test(event.text)).length };
}

function importProKeysTrack(
  chart: Chart,
  track: MidiTrack,
  difficulty: Difficulty,
  context: { ppq: number; resolution: number },
): void {
  const { ppq, resolution } = context;
  const target = ensureTrack(chart, "proKeys", difficulty);
  const notes = new Map<string, Note>();
  for (const note of track.notes) {
    if (!isProKeysNote(note)) continue;
    const tick = toTicks(note.startTick, ppq, resolution);
    const end = Math.max(tick, toTicks(note.endTick, ppq, resolution));
    const length = end - tick;
    const type = note.pitch - PRO_KEYS_MIN_PITCH;
    const key = `${tick}:${type}`;
    const existing = notes.get(key);
    if (existing) {
      existing.length = Math.max(existing.length, length);
      continue;
    }
    notes.set(key, { id: uid(), tick, type, length });
  }
  target.notes.push(
    ...[...notes.values()].sort((a, b) => a.tick - b.tick || a.type - b.type),
  );
}

function importInstrumentTrack(
  chart: Chart,
  track: MidiTrack,
  instrument: InstrumentId,
  enhancedOpens: boolean,
  context: { ppq: number; resolution: number; starPower: boolean; warnings: string[] },
): void {
  const { ppq, resolution } = context;
  const tracks = new Map<Difficulty, Track>();
  for (const difficulty of DIFFICULTY_BY_INDEX) {
    const target: Track = { instrument, difficulty, notes: [], phrases: [], events: [] };
    tracks.set(difficulty, target);
    chart.tracks.push(target);
  }

  const isDrums = instrument === "drums";
  const isGhl = instrument.startsWith("ghl");
  const tomSpans = isDrums
    ? [110, 111, 112].flatMap((pitch) => spansOf(track.notes, pitch))
    : [];
  const proDrums = tomSpans.length > 0;

  const taps = spansOf(track.notes, 104);
  const hopos = spansOf(track.notes, 101);
  const dynamicsEnabled = track.texts.some((event) =>
    /ENABLE_CHART_DYNAMICS/i.test(event.text.trim()),
  );
  const atSpan = (spans: { start: number; end: number }[], tick: number) =>
    spans.some((span) => tick >= span.start && tick <= span.end);

  for (const note of track.notes) {
    const band = difficultyBand(note.pitch, instrument);
    if (!band) continue;
    if (band.lane === "open" && !enhancedOpens && !isGhl) continue;

    const target = tracks.get(band.difficulty);
    if (!target) continue;
    const tick = toTicks(note.startTick, ppq, resolution);
    const length = Math.max(0, toTicks(note.endTick, ppq, resolution) - tick);

    const dynamic: Note["dynamic"] =
      isDrums && dynamicsEnabled && band.lane !== "doubleKick" && band.lane !== 0
        ? note.velocity === 127
          ? "accent"
          : note.velocity === 1
            ? "ghost"
            : undefined
        : undefined;

    if (band.lane === "doubleKick") {
      target.notes.push({ id: uid(), tick, type: 0, length: 0, doubleKick: true });
      continue;
    }
    if (band.lane === "open") {
      target.notes.push({ id: uid(), tick, type: 7, length });
      continue;
    }
    if (band.lane === "greenTom") {
      target.notes.push({ id: uid(), tick, type: 4, length, dynamic });
      continue;
    }

    const noteOut: Note = { id: uid(), tick, type: band.lane, length };

    if (isDrums) {
      if (dynamic) noteOut.dynamic = dynamic;
      if (proDrums && band.lane >= 2) {
        const isTom = tomSpans.some(
          (span) => note.startTick >= span.start && note.startTick < span.end,
        );
        noteOut.cymbal = !isTom;
      }
      if (note.pitch % 12 === 5) noteOut.cymbal = false;
    } else {
      if (atSpan(taps, note.startTick)) noteOut.force = "tap";
      else if (atSpan(hopos, note.startTick)) noteOut.force = "hopo";
    }

    target.notes.push(noteOut);
  }

  for (const target of tracks.values()) {
    target.notes.sort((a, b) => a.tick - b.tick || a.type - b.type);
  }

  if (context.starPower) {
    const expert = tracks.get("Expert");
    const spPhrases = spansOf(track.notes, 116);
    if (expert && spPhrases.length) {
      expert.phrases.push(
        ...spPhrases.map((span) => ({
          id: uid("p"),
          tick: toTicks(span.start, ppq, resolution),
          length: Math.max(1, toTicks(span.end, ppq, resolution) - toTicks(span.start, ppq, resolution)),
          kind: "starpower" as const,
        })),
      );
    }
    const fills = spansOf(track.notes, 120);
    if (isDrums && expert && fills.length) {
      expert.phrases.push(
        ...fills.map((span) => ({
          id: uid("p"),
          tick: toTicks(span.start, ppq, resolution),
          length: Math.max(1, toTicks(span.end, ppq, resolution) - toTicks(span.start, ppq, resolution)),
          kind: "fill" as const,
        })),
      );
    }
  }

  const expert = tracks.get("Expert");
  const solos = spansOf(track.notes, 103);
  if (expert && solos.length) {
    for (const span of solos) {
      expert.events.push({ id: uid("e"), tick: toTicks(span.start, ppq, resolution), text: "solo" });
      expert.events.push({
        id: uid("e"),
        tick: Math.max(
          toTicks(span.start, ppq, resolution) + 1,
          toTicks(span.end, ppq, resolution),
        ),
        text: "soloend",
      });
    }
    expert.events.sort((a, b) => a.tick - b.tick);
  }
}

export function midiTrackLabel(entry: MidiChartTrack): string {
  if (entry.instrument) return INSTRUMENTS[entry.instrument].name;
  return entry.trackName;
}

export function totalChartNotes(chart: Chart): number {
  return chart.tracks.reduce((sum, track) => sum + track.notes.length, 0);
}

