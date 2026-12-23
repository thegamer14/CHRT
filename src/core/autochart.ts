import {
  midiTempoToBpm,
  tickToSeconds,
  type MidiFile,
  type MidiNote,
  type MidiTextEvent,
  type MidiTrack,
} from "./midi";
import {
  isLyricEvent,
  lyricBody,
  phraseMarker,
  sortChartEventList,
} from "./lyrics";
import { simplifyNotesFor } from "./simplify";
import { snapTick, Timing } from "./timing";
import type { BpmPoint, ChartEvent, Difficulty, InstrumentId, Note, TimeSigPoint } from "./types";
import {
  INSTRUMENTS,
  PRO_KEYS_MAX_PITCH,
  PRO_KEYS_MIN_PITCH,
  VOCAL_MAX_PITCH,
  VOCAL_MIN_PITCH,
  isHarmonyInstrument,
  isVocalPartInstrument,
  uid,
} from "./types";

export interface MidiTrackInfo {
  index: number;
  name: string;
  noteCount: number;
  isDrumChannel: boolean;
  lyricCount: number;
  vocalNoteCount: number;
}

export type LaneMapping = "pitch" | "tab";

export interface AutoChartOptions {
  resolution: number;
  trackIndex: number | null;
  target: Difficulty;
  maxSimultaneous: number;
  maxNotesPerSecond: number;
  minNoteGapBeats: number;
  sustainGapBeats: number;
  sustainMinBeats: number;
  quantizeDenominator: number;
  useMidiTempo: boolean;
  laneMapping?: LaneMapping;
  instrument?: InstrumentId;
}

export interface AutoChartResult {
  notes: Note[];
  harmonyNotes?: Note[];
  events: ChartEvent[];
  bpms: BpmPoint[];
  timeSigs: TimeSigPoint[];
  stats: {
    inputNotes: number;
    chartedNotes: number;
    chords: number;
    skippedFast: number;
    trackName: string;
    mapping: LaneMapping;
    openNotes: number;
    instrument: InstrumentId;
    lyricEvents: number;
    movedToHarmony: number;
  };
}

export function listMidiTracks(file: MidiFile): MidiTrackInfo[] {
  return file.tracks.map((track) => ({
    index: track.index,
    name: track.name || `Track ${track.index + 1}`,
    noteCount: track.notes.length,
    isDrumChannel: track.notes.length > 0 && track.notes.every((n) => n.channel === 9),
    lyricCount: midiTrackLyrics(track).length,
    vocalNoteCount: track.notes.filter(
      (note) =>
        note.channel !== 9 && note.pitch >= VOCAL_MIN_PITCH && note.pitch <= VOCAL_MAX_PITCH,
    ).length,
  }));
}

export const DEFAULT_AUTOCHART_RULES = {
  maxSimultaneous: 3,
  maxNotesPerSecond: 14,
  minNoteGapBeats: 0.25,
  sustainGapBeats: 0.125,
  sustainMinBeats: 0.4,
  quantizeDenominator: 16,
} as const;

export interface AutoChartTrackRequest {
  trackIndex: number;
  instrument: InstrumentId;
}

export interface AutoChartTrackSetResult {
  tracks: { instrument: InstrumentId; notes: Note[]; events: ChartEvent[]; trackName: string }[];
  bpms: BpmPoint[];
  timeSigs: TimeSigPoint[];
  skipped: { instrument: InstrumentId; reason: string }[];
  lyrics?: ChartEvent[];
}

export function autoChartTrackSet(
  file: MidiFile,
  requests: AutoChartTrackRequest[],
  options: {
    resolution: number;
    target?: Difficulty;
    rules?: Partial<typeof DEFAULT_AUTOCHART_RULES>;
    useMidiTempo?: boolean;
    laneMapping?: LaneMapping;
  },
): AutoChartTrackSetResult {
  const target = options.target ?? "Expert";
  const rules = { ...DEFAULT_AUTOCHART_RULES, ...options.rules };
  const tracks: AutoChartTrackSetResult["tracks"] = [];
  const skipped: AutoChartTrackSetResult["skipped"] = [];
  let bpms: BpmPoint[] = [];
  let timeSigs: TimeSigPoint[] = [];
  const handled = new Set<InstrumentId>();
  const isVocalRequest = (instrument: InstrumentId): boolean =>
    instrument === "vocals" || isHarmonyInstrument(instrument);
  const vocalRequests = requests.filter((request) => isVocalRequest(request.instrument));
  const regularRequests = requests.filter((request) => !isVocalRequest(request.instrument));

  for (const request of regularRequests) {
    if (handled.has(request.instrument)) {
      skipped.push({
        instrument: request.instrument,
        reason: `${INSTRUMENTS[request.instrument].name} was already charted from another track`,
      });
      continue;
    }
    try {
      const result = autoChartMidi(file, {
        resolution: options.resolution,
        trackIndex: request.trackIndex,
        target,
        maxSimultaneous: rules.maxSimultaneous,
        maxNotesPerSecond: rules.maxNotesPerSecond,
        minNoteGapBeats: rules.minNoteGapBeats,
        sustainGapBeats: rules.sustainGapBeats,
        sustainMinBeats: rules.sustainMinBeats,
        quantizeDenominator: rules.quantizeDenominator,
        useMidiTempo: options.useMidiTempo ?? true,
        laneMapping: options.laneMapping,
        instrument: request.instrument,
      });
      if (!result.notes.length && !result.events.length) continue;
      if (!bpms.length) {
        bpms = result.bpms;
        timeSigs = result.timeSigs;
      }
      handled.add(request.instrument);
      tracks.push({
        instrument: request.instrument,
        notes: result.notes,
        events: [],
        trackName: result.stats.trackName,
      });
    } catch (cause) {
      skipped.push({
        instrument: request.instrument,
        reason: cause instanceof Error ? cause.message : "could not be charted",
      });
    }
  }

  if (vocalRequests.length) {
    const collected: CollectedVocalPart[] = [];
    let order = 0;
    for (const request of vocalRequests) {
      const track = file.tracks.find((candidate) => candidate.index === request.trackIndex);
      if (!track) {
        skipped.push({ instrument: "vocals", reason: `Track ${request.trackIndex + 1} was not found` });
        continue;
      }
      const pieces = splitVocalTrackByChannel(track);
      let added = 0;
      for (const piece of pieces) {
        const part = vocalPartFromTrack(piece, file.ppq, options.resolution);
        if (!part.notes.length && !part.events.length) continue;
        order += 1;
        collected.push({
          name: piece.name || `Track ${track.index + 1}`,
          notes: part.notes,
          events: part.events,
          harmonySlot: harmonySlotForName(piece.name),
          order,
        });
        added += 1;
      }
      if (!added) {
        skipped.push({
          instrument: "vocals",
          reason: `"${track.name || `Track ${track.index + 1}`}" has no vocal notes or lyrics`,
        });
      }
    }

    if (collected.length) {
      const maps = readTempoMaps(file, options.resolution, options.useMidiTempo ?? true);
      if (!bpms.length) {
        bpms = maps.bpms;
        timeSigs = maps.timeSigs;
      }
      const ranked = [...collected].sort(
        (a, b) => vocalLeadRank(a.name) - vocalLeadRank(b.name) || a.order - b.order,
      );
      const parts: CollectedVocalPart[] = [];
      for (const part of ranked) {
        const duplicate = parts.some((existing) => isDuplicateVocalPart(existing, part));
        if (duplicate) {
          skipped.push({
            instrument: "vocals",
            reason: `"${part.name}" repeats another vocal part and was skipped`,
          });
          continue;
        }
        parts.push(part);
      }
      const assembled = assembleVocalEntries(parts, options.resolution);
      tracks.push(...assembled.entries);
      for (const name of assembled.leftOut) {
        skipped.push({
          instrument: "vocals",
          reason: `"${name}" was left out — harmonies use at most three parts (HARM1–HARM3)`,
        });
      }
    }
  }

  const hasLyricWords = tracks.some(
    (track) =>
      isVocalPartInstrument(track.instrument) &&
      track.events.some((event) => isLyricEvent(event.text)),
  );
  const lyrics = hasLyricWords ? [] : fileLyrics(file, options.resolution).events;
  return { tracks, bpms, timeSigs, skipped, lyrics };
}

interface Voice {
  pitch: number;
  tab?: MidiNote["tab"];
}

interface Attack {
  tick: number;
  midiTick: number;
  seconds: number;
  voices: Voice[];
  durationTicks: number;
}

interface DrumHit {
  type: number;
  cymbal?: boolean;
  doubleKick?: boolean;
}

function drumHitForPitch(pitch: number): DrumHit {
  if (pitch === 35 || pitch === 36) return { type: 0 };
  if (pitch === 37 || pitch === 38 || pitch === 39 || pitch === 40) return { type: 1 };
  if (pitch === 42 || pitch === 44 || pitch === 46) return { type: 2, cymbal: true };
  if (pitch === 51 || pitch === 53 || pitch === 59) return { type: 3, cymbal: true };
  if (pitch === 49 || pitch === 52 || pitch === 55 || pitch === 57) return { type: 4, cymbal: true };
  if (pitch >= 41 && pitch <= 50) return { type: 3, cymbal: false };
  if (pitch < 35) return { type: 0 };
  if (pitch < 38) return { type: 1 };
  if (pitch < 48) return { type: 2, cymbal: true };
  if (pitch < 55) return { type: 3, cymbal: false };
  return { type: 4, cymbal: true };
}

const MELODIC_DRUM_LANES: DrumHit[] = [
  { type: 0 },
  { type: 1 },
  { type: 2, cymbal: true },
  { type: 3, cymbal: false },
  { type: 4, cymbal: true },
];

export interface PhraseSpan {
  start: number;
  end: number;
}

export interface VocalWord {
  tick: number;
  text: string;
}

export interface VocalPartData {
  notes: Note[];
  events: ChartEvent[];
  lyricEvents: number;
}

interface CollectedVocalPart {
  name: string;
  notes: Note[];
  events: ChartEvent[];
  harmonySlot: number | null;
  order: number;
}

function clampVocalPitch(pitch: number): number {
  let value = Math.round(pitch);
  while (value > VOCAL_MAX_PITCH) value -= 12;
  while (value < VOCAL_MIN_PITCH) value += 12;
  return Math.min(VOCAL_MAX_PITCH, Math.max(VOCAL_MIN_PITCH, value));
}

function foldProKeysPitch(pitch: number): number {
  let value = Math.round(pitch);
  while (value > PRO_KEYS_MAX_PITCH) value -= 12;
  while (value < PRO_KEYS_MIN_PITCH) value += 12;
  return Math.min(PRO_KEYS_MAX_PITCH, Math.max(PRO_KEYS_MIN_PITCH, value));
}

function isVocalTrackName(name: string): boolean {
  return /\b(vocals?|voice|choir|harm(?:ony|onies)?\s*[1-3]?|bgv|lyrics?)\b/i.test(name.trim());
}

export function midiTrackLyrics(track: MidiTrack): MidiTextEvent[] {
  const lyrics = track.texts.filter((event) => event.kind === "lyric" && event.text.trim());
  if (lyrics.length) return lyrics;
  if (!isVocalTrackName(track.name)) return [];
  return track.texts.filter((event) => {
    if (event.kind !== "text") return false;
    const text = event.text.trim();
    return (
      Boolean(text) &&
      !text.startsWith("[") &&
      !/^(section\s|enhanced_opens$|enable_chart_dynamics$)/i.test(text)
    );
  });
}

function lyricsEventsFromTexts(
  track: MidiTrack,
  ppq: number,
  resolution: number,
): { events: ChartEvent[]; words: number } {
  const texts = midiTrackLyrics(track);
  if (!texts.length) return { events: [], words: 0 };
  const source: MidiTrack = { index: -1, name: track.name, notes: [], programs: new Set(), texts };
  const part = vocalPartFromTrack(source, ppq, resolution);
  return { events: part.events, words: part.lyricEvents };
}

export function fileLyrics(
  file: MidiFile,
  resolution: number,
): { events: ChartEvent[]; words: number } {
  const rank = (name: string): number =>
    /^part vocals$/i.test(name.trim()) ? 0 : isVocalTrackName(name) ? 1 : 2;
  const candidates = file.tracks
    .map((track) => ({ track, lyrics: midiTrackLyrics(track) }))
    .filter((entry) => entry.lyrics.length > 0)
    .sort(
      (a, b) =>
        rank(a.track.name) - rank(b.track.name) ||
        b.lyrics.length - a.lyrics.length ||
        a.track.index - b.track.index,
    );
  const best = candidates[0];
  if (!best) return { events: [], words: 0 };
  const source: MidiTrack = {
    index: best.track.index,
    name: best.track.name,
    notes: [],
    programs: new Set(),
    texts: best.lyrics,
  };
  return lyricsEventsFromTexts(source, file.ppq, resolution);
}

export function splitOverlappingVocalNotes(notes: Note[]): { notes: Note[]; moved: Note[] } {
  const ordered = [...notes].sort(
    (a, b) => a.tick - b.tick || b.type - a.type || b.length - a.length,
  );
  const kept: Note[] = [];
  const moved: Note[] = [];
  let heldEnd = -1;
  let lastStart = -1;
  for (const note of ordered) {
    const end = note.tick + Math.max(0, note.length);
    if (kept.length > 0 && (note.tick < heldEnd || note.tick === lastStart)) {
      moved.push(note);
      continue;
    }
    kept.push(note);
    heldEnd = Math.max(heldEnd, end);
    lastStart = note.tick;
  }
  const byTick = (a: Note, b: Note) => a.tick - b.tick || a.type - b.type;
  return { notes: kept.sort(byTick), moved: moved.sort(byTick) };
}

function mergeVocalNotes(primary: Note[], extra: Note[]): Note[] {
  const byKey = new Map<string, Note>();
  for (const note of [...primary, ...extra]) {
    const key = `${note.tick}:${note.type}`;
    const existing = byKey.get(key);
    if (!existing || note.length > existing.length) byKey.set(key, note);
  }
  return [...byKey.values()].sort((a, b) => a.tick - b.tick || a.type - b.type);
}

export function mergePhraseSpans(spans: PhraseSpan[]): PhraseSpan[] {
  const sorted = spans
    .filter((span) => Number.isFinite(span.start) && Number.isFinite(span.end))
    .map((span) => {
      const start = Math.max(0, Math.round(span.start));
      return { start, end: Math.max(start + 1, Math.round(span.end)) };
    })
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: PhraseSpan[] = [];
  for (const span of sorted) {
    const last = merged[merged.length - 1];
    if (last && span.start < last.end) {
      last.end = Math.max(last.end, span.end);
    } else {
      merged.push({ ...span });
    }
  }
  return merged;
}

export function phraseSpansFromEvents(events: ChartEvent[]): PhraseSpan[] {
  const sorted = [...events].sort((a, b) => a.tick - b.tick);
  const spans: PhraseSpan[] = [];
  let open: PhraseSpan | null = null;
  for (const event of sorted) {
    const marker = phraseMarker(event.text);
    if (marker === "start") {
      if (open) spans.push(open);
      open = { start: Math.max(0, event.tick), end: Math.max(0, event.tick) };
    } else if (marker === "end" && open) {
      open.end = Math.max(open.start, event.tick);
      spans.push(open);
      open = null;
    }
  }
  if (open) {
    const words = sorted.filter((event) => isLyricEvent(event.text) && event.tick >= open!.start);
    open.end = Math.max(open.start, words[words.length - 1]?.tick ?? open.start);
    spans.push(open);
  }
  return mergePhraseSpans(spans);
}

function coveredBySpan(spans: PhraseSpan[], tick: number): boolean {
  return spans.some((span) => tick >= span.start && tick <= span.end);
}

export function lyricWordsFromEvents(events: ChartEvent[]): VocalWord[] {
  return events
    .filter((event) => isLyricEvent(event.text))
    .map((event) => ({ tick: Math.max(0, event.tick), text: lyricBody(event.text).trim() }))
    .filter((word) => word.text.length > 0)
    .sort((a, b) => a.tick - b.tick);
}

function eventsFromSpansAndWords(spans: PhraseSpan[], words: VocalWord[]): ChartEvent[] {
  const merged = mergePhraseSpans(spans);
  const events: ChartEvent[] = [];
  for (const span of merged) {
    events.push({ id: uid("e"), tick: span.start, text: "phrase_start" });
    events.push({ id: uid("e"), tick: span.end, text: "phrase_end" });
  }
  for (const word of words) {
    let owner: PhraseSpan | null = null;
    for (const span of merged) {
      if (word.tick >= span.start && word.tick <= span.end && (!owner || span.start >= owner.start)) {
        owner = span;
      }
    }
    if (!owner) continue;
    events.push({ id: uid("e"), tick: word.tick, text: `lyric ${word.text}` });
  }
  return sortChartEventList(events);
}

const LYRIC_SYMBOLS = "+#^*%$/";

export function splitSlideMarkup(text: string): { slide: boolean; text: string } {
  let start = text.length;
  while (start > 0 && LYRIC_SYMBOLS.includes(text[start - 1])) start -= 1;
  const tail = text.slice(start);
  if (!tail.includes("+")) return { slide: false, text };
  return { slide: true, text: `${text.slice(0, start)}${tail.replace("+", "")}` };
}

function hasVisibleLyric(text: string): boolean {
  return text.replace(/[+#^*%$/§_]/g, "").trim().length > 0;
}

export function hiddenWord(text: string): string {
  return text.endsWith("$") ? text : `${text}$`;
}

export interface AlignedVocalWords {
  words: VocalWord[];
  moves: Map<number, number>;
}

export function alignVocalWords(
  notes: Note[],
  words: VocalWord[],
  snap = true,
): AlignedVocalWords {
  const sortedNotes = [...new Set(notes.map((note) => Math.max(0, Math.round(note.tick))))].sort(
    (a, b) => a - b,
  );
  const deduped: VocalWord[] = [];
  const seenTicks = new Set<number>();
  for (const word of [...words].sort((a, b) => a.tick - b.tick)) {
    const tick = Math.max(0, Math.round(word.tick));
    const text = word.text.trim();
    if (!text || seenTicks.has(tick)) continue;
    seenTicks.add(tick);
    deduped.push({ tick, text });
  }
  const moves = new Map<number, number>();
  if (!sortedNotes.length || !deduped.length) {
    for (const word of deduped) moves.set(word.tick, word.tick);
    return { words: deduped, moves };
  }
  const noteSet = new Set(sortedNotes);
  const assigned = new Map<number, string>();
  const leftover: VocalWord[] = [];
  for (const word of deduped) {
    if (noteSet.has(word.tick) && !assigned.has(word.tick)) {
      assigned.set(word.tick, word.text);
      moves.set(word.tick, word.tick);
    } else {
      leftover.push(word);
    }
  }
  if (leftover.length && snap) {
    const unclaimed = sortedNotes.filter((tick) => !assigned.has(tick));
    if (assigned.size === 0 && deduped.length === sortedNotes.length && unclaimed.length === deduped.length) {
      deduped.forEach((word, index) => {
        const target = sortedNotes[index];
        assigned.set(target, word.text);
        moves.set(word.tick, target);
      });
    } else {
      let cursor = 0;
      for (const word of leftover) {
        let bestIndex = -1;
        let bestDistance = Infinity;
        for (let i = cursor; i < unclaimed.length; i++) {
          const tick = unclaimed[i];
          const distance = Math.abs(tick - word.tick);
          if (distance < bestDistance) {
            bestDistance = distance;
            bestIndex = i;
          }
          if (tick > word.tick && distance > bestDistance) break;
        }
        if (bestIndex < 0) break;
        const target = unclaimed[bestIndex];
        assigned.set(target, word.text);
        moves.set(word.tick, target);
        unclaimed.splice(bestIndex, 1);
        cursor = Math.max(0, Math.min(bestIndex, unclaimed.length));
      }
    }
  }
  const out = [...assigned.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([tick, text]) => ({ tick, text }));
  return { words: out, moves };
}

function spansWithCoverage(
  spans: PhraseSpan[],
  points: { tick: number; end: number }[],
  resolution: number,
): PhraseSpan[] {
  const merged = mergePhraseSpans(spans);
  const covered = (tick: number) => merged.some((span) => tick >= span.start && tick < span.end);
  const uncovered = points
    .map((point) => ({
      tick: Math.max(0, Math.round(point.tick)),
      end: Math.max(1, Math.round(point.end)),
    }))
    .filter((point) => !covered(point.tick))
    .sort((a, b) => a.tick - b.tick || a.end - b.end);
  if (!uncovered.length) return merged;
  const gap = Math.max(1, Math.round(resolution));
  const added: PhraseSpan[] = [];
  let start = uncovered[0].tick;
  let lastTick = uncovered[0].tick;
  let end = uncovered[0].tick + uncovered[0].end;
  const flush = () => {
    added.push({ start, end: Math.max(start + 1, end) });
  };
  for (let i = 1; i < uncovered.length; i++) {
    const point = uncovered[i];
    if (point.tick - lastTick > gap) {
      flush();
      start = point.tick;
      end = point.tick + point.end;
    } else {
      end = Math.max(end, point.tick + point.end);
    }
    lastTick = point.tick;
  }
  flush();
  return mergePhraseSpans([...merged, ...added]);
}

export interface VocalTrackEventOptions {
  resolution: number;
  extraSpans?: PhraseSpan[];
  coverNotes?: Note[];
  dropTicks?: Set<number>;
  onlyTicks?: Set<number>;
  hiddenTicks?: Set<number>;
  fillWords?: VocalWord[];
  snap?: boolean;
  phrases?: boolean;
}

export function buildVocalTrackEvents(
  source: ChartEvent[],
  notes: Note[],
  options: VocalTrackEventOptions,
): ChartEvent[] {
  const resolution = Math.max(1, Math.round(options.resolution));
  const noteTicks = new Set(notes.map((note) => Math.max(0, Math.round(note.tick))));
  let words = lyricWordsFromEvents(source);
  if (options.dropTicks?.size) {
    const dropTicks = options.dropTicks;
    words = words.filter((word) => !dropTicks.has(word.tick) || noteTicks.has(word.tick));
  }
  if (options.onlyTicks?.size) {
    const onlyTicks = options.onlyTicks;
    words = words.filter((word) => onlyTicks.has(word.tick));
  }
  if (notes.length) {
    words = alignVocalWords(notes, words, options.snap !== false).words;
  } else {
    words = alignVocalWords([], words, false).words;
  }
  if (options.hiddenTicks?.size) {
    const hiddenTicks = options.hiddenTicks;
    words = words.map((word) =>
      hiddenTicks.has(word.tick) ? { tick: word.tick, text: hiddenWord(word.text) } : word,
    );
  }
  if (options.fillWords?.length && noteTicks.size) {
    const byTick = new Map(words.map((word) => [word.tick, word.text]));
    for (const word of options.fillWords) {
      const tick = Math.max(0, Math.round(word.tick));
      const text = word.text.trim();
      if (!text || !noteTicks.has(tick) || byTick.has(tick)) continue;
      byTick.set(tick, text);
    }
    words = [...byTick.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([tick, text]) => ({ tick, text }));
  }
  if (options.phrases === false) {
    return sortChartEventList(
      words.map((word) => ({ id: uid("e"), tick: word.tick, text: `lyric ${word.text}` })),
    );
  }
  const spans = mergePhraseSpans([...phraseSpansFromEvents(source), ...(options.extraSpans ?? [])]);
  const points: { tick: number; end: number }[] = [];
  for (const note of notes) {
    points.push({
      tick: Math.max(0, Math.round(note.tick)),
      end: Math.max(1, Math.round(note.length)),
    });
  }
  for (const note of options.coverNotes ?? []) {
    points.push({
      tick: Math.max(0, Math.round(note.tick)),
      end: Math.max(1, Math.round(note.length)),
    });
  }
  for (const word of words) {
    points.push({ tick: word.tick, end: Math.max(1, Math.round(resolution / 4)) });
  }
  return eventsFromSpansAndWords(spansWithCoverage(spans, points, resolution), words);
}

function reassignSlides(notes: Note[], rawSlides: Set<number>, moves: Map<number, number>): void {
  const slideTicks = new Set<number>();
  for (const tick of rawSlides) {
    const target = moves.get(tick);
    slideTicks.add(target != null ? target : tick);
  }
  for (const note of notes) {
    if (slideTicks.has(note.tick)) note.slide = true;
  }
}

function phraseSpansFromMidiNotes(track: MidiTrack, scale: number): PhraseSpan[] {
  return mergePhraseSpans(
    track.notes
      .filter((note) => note.pitch === 105)
      .map((note) => ({
        start: Math.max(0, Math.round(note.startTick * scale)),
        end: Math.max(1, Math.round(Math.max(note.endTick, note.startTick + 1) * scale)),
      })),
  );
}

export function vocalPartFromTrack(track: MidiTrack, ppq: number, resolution: number): VocalPartData {
  const scale = resolution / ppq;
  const mapped = track.notes
    .filter(
      (note) =>
        note.channel !== 9 && note.pitch >= VOCAL_MIN_PITCH && note.pitch <= VOCAL_MAX_PITCH,
    )
    .map((note) => {
      const tick = Math.max(0, Math.round(note.startTick * scale));
      const end = Math.max(tick, Math.round(Math.max(note.endTick, note.startTick) * scale));
      return { tick, end, type: clampVocalPitch(note.pitch) - VOCAL_MIN_PITCH };
    })
    .sort((a, b) => a.tick - b.tick || a.type - b.type || b.end - a.end);
  const notes: Note[] = [];
  const seen = new Set<string>();
  for (const entry of mapped) {
    const key = `${entry.tick}:${entry.type}`;
    if (seen.has(key)) continue;
    seen.add(key);
    notes.push({
      id: uid(),
      tick: entry.tick,
      type: entry.type,
      length: Math.max(0, entry.end - entry.tick),
    });
  }
  const nextByType = new Map<number, number>();
  for (let i = notes.length - 1; i >= 0; i--) {
    const note = notes[i];
    const next = nextByType.get(note.type);
    if (next != null && note.length > 0) note.length = Math.max(0, Math.min(note.length, next - note.tick));
    nextByType.set(note.type, note.tick);
  }

  const rawSlides = new Set<number>();
  const rawWords: VocalWord[] = [];
  const seenTicks = new Set<number>();
  for (const event of midiTrackLyrics(track)) {
    const raw = event.text.trim();
    if (!raw) continue;
    const tick = Math.max(0, Math.round(event.tick * scale));
    if (seenTicks.has(tick)) continue;
    seenTicks.add(tick);
    const parsed = splitSlideMarkup(raw);
    if (parsed.slide) rawSlides.add(tick);
    const text = parsed.text.trim();
    if (!hasVisibleLyric(text)) continue;
    rawWords.push({ tick, text });
  }
  let words = [...rawWords].sort((a, b) => a.tick - b.tick);
  if (notes.length && words.length) {
    const aligned = alignVocalWords(notes, words);
    words = aligned.words;
    reassignSlides(notes, rawSlides, aligned.moves);
  } else {
    reassignSlides(notes, rawSlides, new Map());
  }

  const spans: PhraseSpan[] = phraseSpansFromMidiNotes(track, scale);
  let current = mergePhraseSpans(spans);

  let wordGroup: VocalWord[] = [];
  const flushWords = () => {
    if (!wordGroup.length) return;
    spans.push({
      start: wordGroup[0].tick,
      end: wordGroup[wordGroup.length - 1].tick + Math.round(resolution / 2),
    });
    wordGroup = [];
  };
  for (const word of words) {
    if (coveredBySpan(current, word.tick)) {
      flushWords();
      continue;
    }
    if (wordGroup.length && word.tick - wordGroup[wordGroup.length - 1].tick > resolution * 2) {
      flushWords();
    }
    wordGroup.push(word);
  }
  flushWords();
  current = mergePhraseSpans(spans);

  let noteGroup: Note[] = [];
  let noteGroupEnd = 0;
  const flushNotes = () => {
    if (!noteGroup.length) return;
    spans.push({
      start: noteGroup[0].tick,
      end: Math.max(noteGroupEnd, noteGroup[noteGroup.length - 1].tick + 1),
    });
    noteGroup = [];
    noteGroupEnd = 0;
  };
  for (const note of notes) {
    if (coveredBySpan(current, note.tick)) {
      flushNotes();
      continue;
    }
    const end = note.tick + Math.max(1, note.length);
    if (noteGroup.length && note.tick - noteGroupEnd > resolution) flushNotes();
    if (!noteGroup.length) noteGroupEnd = end;
    else noteGroupEnd = Math.max(noteGroupEnd, end);
    noteGroup.push(note);
  }
  flushNotes();
  current = mergePhraseSpans(spans);

  const events = eventsFromSpansAndWords(current, words);
  return {
    notes,
    events,
    lyricEvents: events.filter((event) => isLyricEvent(event.text)).length,
  };
}

function splitVocalTrackByChannel(track: MidiTrack): MidiTrack[] {
  const vocalNotes = track.notes.filter(
    (note) =>
      note.channel !== 9 && note.pitch >= VOCAL_MIN_PITCH && note.pitch <= VOCAL_MAX_PITCH,
  );
  const channels = [...new Set(vocalNotes.map((note) => note.channel))].sort((a, b) => a - b);
  if (channels.length <= 1) return [track];
  const lyricEvents = track.texts.filter((event) => event.kind === "lyric" && event.text.trim());
  return channels.map((channel, index) => {
    const notes = track.notes.filter(
      (note) => note.channel === channel || note.pitch === 105 || note.pitch === 106,
    );
    const texts = lyricEvents.filter((event) => {
      let nearest = channels[0];
      let best = Infinity;
      for (const note of vocalNotes) {
        const distance = Math.abs(note.startTick - event.tick);
        if (distance < best || (distance === best && note.channel < nearest)) {
          best = distance;
          nearest = note.channel;
        }
      }
      return nearest === channel;
    });
    return {
      ...track,
      index: track.index * 10 + index,
      name: index === 0 ? track.name : `${track.name || `Track ${track.index + 1}`} ${index + 1}`,
      notes,
      texts,
    };
  });
}

function vocalLeadRank(name: string): number {
  const value = name.toLowerCase();
  if (/\b(lead|main|melody|solo|primary)\b/.test(value)) return 0;
  if (
    /\b(back|backing|harmony|harm|choir|bgv|ooh|aah|group|chorus)\b/.test(value) ||
    /^\s*harm ?\d/.test(value) ||
    /\bvocals? ?[2-9]\b/.test(value)
  ) {
    return 2;
  }
  return 1;
}

function overlapRatio(a: Set<string>, b: Set<string>): number {
  if (!a.size && !b.size) return 1;
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const value of a) if (b.has(value)) shared += 1;
  return shared / Math.max(a.size, b.size);
}

function isDuplicateVocalPart(a: CollectedVocalPart, b: CollectedVocalPart): boolean {
  const aHasNotes = a.notes.length > 0;
  const bHasNotes = b.notes.length > 0;
  if (aHasNotes && bHasNotes) {
    const noteRatio = overlapRatio(
      new Set(a.notes.map((note) => `${note.tick}:${note.type}`)),
      new Set(b.notes.map((note) => `${note.tick}:${note.type}`)),
    );
    if (noteRatio < 1) return false;
    const aWords = lyricWordsFromEvents(a.events);
    const bWords = lyricWordsFromEvents(b.events);
    if (aWords.length && bWords.length) {
      const lyricRatio = overlapRatio(
        new Set(aWords.map((word) => `${word.tick}:${word.text}`)),
        new Set(bWords.map((word) => `${word.tick}:${word.text}`)),
      );
      if (lyricRatio < 1) return false;
    }
    return true;
  }
  if (!aHasNotes && !bHasNotes) {
    const aWords = lyricWordsFromEvents(a.events);
    const bWords = lyricWordsFromEvents(b.events);
    if (!aWords.length || !bWords.length) return false;
    return (
      overlapRatio(
        new Set(aWords.map((word) => `${word.tick}:${word.text}`)),
        new Set(bWords.map((word) => `${word.tick}:${word.text}`)),
      ) >= 1
    );
  }
  return false;
}

function harmonySlotForName(name: string): number | null {
  const match = /^\s*(?:part\s+)?harm(?:ony)?\s*([1-3])\s*$/i.exec(name);
  return match ? Number.parseInt(match[1], 10) : null;
}

function assembleVocalEntries(
  parts: CollectedVocalPart[],
  resolution: number,
): { entries: AutoChartTrackSetResult["tracks"]; leftOut: string[] } {
  if (!parts.length) return { entries: [], leftOut: [] };
  const cloneNotes = (notes: Note[]): Note[] => notes.map((note) => ({ ...note, id: uid() }));
  const lead =
    parts.find((part) => part.harmonySlot == null) ??
    parts.find((part) => part.harmonySlot === 1) ??
    parts[0];
  const leadSlot = lead.harmonySlot;
  const explicit = new Map<number, CollectedVocalPart>();
  const extras: CollectedVocalPart[] = [];
  for (const part of parts) {
    if (part === lead) continue;
    const slot = part.harmonySlot;
    if (slot != null && slot >= 1 && slot <= 3 && slot !== leadSlot && !explicit.has(slot)) {
      explicit.set(slot, part);
    } else {
      extras.push(part);
    }
  }
  const slot1 = explicit.get(1) ?? null;
  const slot2 = explicit.get(2) ?? extras.shift() ?? null;
  const slot3 = explicit.get(3) ?? extras.shift() ?? null;
  const leftOut = extras.map((part) => part.name);

  const leadSplit = splitOverlappingVocalNotes(lead.notes);
  const leadNotes = leadSplit.notes;
  const movedFromLead = leadSplit.moved;
  const leadTicks = new Set(leadNotes.map((note) => Math.round(note.tick)));
  const movedTicks = new Set(movedFromLead.map((note) => Math.round(note.tick)));
  const movedOnlyTicks = new Set([...movedTicks].filter((tick) => !leadTicks.has(tick)));
  const leadWords = lyricWordsFromEvents(lead.events);
  const movedWords = leadWords
    .filter((word) => movedTicks.has(Math.round(word.tick)))
    .map((word) => ({
      tick: Math.round(word.tick),
      text: leadTicks.has(Math.round(word.tick)) ? hiddenWord(word.text) : word.text,
    }));
  const harm1Notes = slot1 ? splitOverlappingVocalNotes(slot1.notes).notes : leadNotes;
  const harm2Split = splitOverlappingVocalNotes(mergeVocalNotes(slot2?.notes ?? [], movedFromLead));
  const harm2Notes = harm2Split.notes;
  const harm3Split = splitOverlappingVocalNotes(mergeVocalNotes(slot3?.notes ?? [], harm2Split.moved));
  const harm3Notes = harm3Split.notes;
  const hasHarmony =
    Boolean(slot1 || slot2 || slot3) ||
    movedFromLead.length > 0 ||
    harm2Notes.length > 0 ||
    harm3Notes.length > 0;
  const leadEvents = buildVocalTrackEvents(lead.events, leadNotes, {
    resolution,
    dropTicks: movedOnlyTicks,
  });
  const entries: AutoChartTrackSetResult["tracks"] = [
    {
      instrument: "vocals",
      notes: cloneNotes(leadNotes),
      events: leadEvents,
      trackName: lead.name,
    },
  ];
  if (!hasHarmony) return { entries, leftOut };

  const allSpans = mergePhraseSpans(
    [lead.events, slot1?.events ?? [], slot2?.events ?? [], slot3?.events ?? []].flatMap((events) =>
      phraseSpansFromEvents(events),
    ),
  );
  const harm1Events = buildVocalTrackEvents(slot1 ? slot1.events : lead.events, harm1Notes, {
    resolution,
    dropTicks: slot1 ? undefined : movedOnlyTicks,
    extraSpans: allSpans,
    coverNotes: [...harm2Notes, ...harm3Notes],
    fillWords: slot1 ? leadWords : undefined,
  });
  entries.push({
    instrument: "harm1",
    notes: cloneNotes(harm1Notes),
    events: harm1Events,
    trackName: slot1?.name ?? lead.name,
  });

  const harm2Events = buildVocalTrackEvents(slot2 ? slot2.events : [], harm2Notes, {
    resolution,
    extraSpans: allSpans,
    coverNotes: harm3Notes,
    onlyTicks: slot2 ? undefined : movedOnlyTicks,
    fillWords: movedWords,
  });
  if (harm2Notes.length || (slot2 && harm2Events.length) || movedOnlyTicks.size > 0) {
    entries.push({
      instrument: "harm2",
      notes: cloneNotes(harm2Notes),
      events: harm2Events,
      trackName: slot2?.name ?? lead.name,
    });
  }

  const harm3Ticks = new Set(harm3Notes.map((note) => Math.round(note.tick)));
  const harm3Fill =
    !slot3 && harm3Notes.length
      ? lyricWordsFromEvents(harm2Events)
          .filter((word) => harm3Ticks.has(Math.round(word.tick)))
          .map((word) => ({ tick: Math.round(word.tick), text: hiddenWord(word.text) }))
      : undefined;
  const harm3Events = buildVocalTrackEvents(slot3 ? slot3.events : [], harm3Notes, {
    resolution,
    phrases: false,
    fillWords: harm3Fill,
  });
  if (slot3 || harm3Split.notes.length) {
    entries.push({
      instrument: "harm3",
      notes: cloneNotes(harm3Notes),
      events: harm3Events,
      trackName: slot3?.name ?? lead.name,
    });
  }
  return { entries, leftOut };
}

function spreadTabChord(voices: Voice[], rawLanes: number[], maxLane: number): number[] {
  const ordered = voices
    .map((voice, index) => ({
      lane: rawLanes[index],
      order: voice.tab?.openPitch ?? voice.pitch,
    }))
    .sort((a, b) => a.order - b.order);
  const spread: number[] = [];
  let previous = -1;
  for (const entry of ordered) {
    const lane = Math.max(entry.lane, previous + 1);
    spread.push(lane);
    previous = lane;
  }
  const overflow = (spread[spread.length - 1] ?? 0) - maxLane;
  return spread.map((lane) =>
    Math.min(maxLane, Math.max(0, overflow > 0 ? lane - overflow : lane)),
  );
}

function readTempoMaps(
  file: MidiFile,
  resolution: number,
  useMidiTempo: boolean,
): { bpms: BpmPoint[]; timeSigs: TimeSigPoint[] } {
  const scale = resolution / file.ppq;
  const bpms: BpmPoint[] = [];
  if (useMidiTempo) {
    for (const tempo of file.tempos) {
      const tick = Math.max(0, Math.round(tempo.tick * scale));
      const bpm = Math.round(midiTempoToBpm(tempo.usPerQuarter) * 1000) / 1000;
      const existing = bpms.findIndex((b) => b.tick === tick);
      if (existing >= 0) bpms[existing] = { tick, bpm };
      else bpms.push({ tick, bpm });
    }
  }
  if (!bpms.length || bpms[0].tick !== 0) bpms.unshift({ tick: 0, bpm: bpms[0]?.bpm ?? 120 });
  bpms.sort((a, b) => a.tick - b.tick);

  const timeSigs: TimeSigPoint[] = [];
  if (useMidiTempo) {
    for (const sig of file.timeSigs) {
      const tick = Math.max(0, Math.round(sig.tick * scale));
      if (!timeSigs.some((s) => s.tick === tick)) {
        timeSigs.push({ tick, numerator: sig.numerator, denominator: sig.denominator });
      }
    }
  }
  if (!timeSigs.length || timeSigs[0].tick !== 0) {
    timeSigs.unshift({ tick: 0, numerator: 4, denominator: 4 });
  }
  timeSigs.sort((a, b) => a.tick - b.tick);
  return { bpms, timeSigs };
}

export function autoChartMidi(file: MidiFile, options: AutoChartOptions): AutoChartResult {
  const resolution = options.resolution;
  const scale = resolution / file.ppq;
  const instrument: InstrumentId = options.instrument ?? "guitar";
  const isVocals = instrument === "vocals";
  const isDrums = instrument === "drums";
  const isProKeys = instrument === "proKeys";
  const isGhl = instrument.startsWith("ghl");
  const { bpms, timeSigs } = readTempoMaps(file, resolution, options.useMidiTempo ?? true);

  const lyricCount = (track: MidiTrack): number => midiTrackLyrics(track).length;

  const candidates = file.tracks.filter((track) =>
    isVocals ? track.notes.length > 0 || lyricCount(track) > 0 : track.notes.length > 0,
  );
  if (!candidates.length) {
    throw new Error(
      isVocals
        ? "That file doesn't contain any lyrics to convert to vocals."
        : "That MIDI file doesn't contain any notes.",
    );
  }
  const chosen =
    (options.trackIndex != null
      ? candidates.find((track) => track.index === options.trackIndex)
      : undefined) ??
    (isVocals
      ? [...candidates].sort(
          (a, b) =>
            lyricCount(b) - lyricCount(a) ||
            b.notes.filter(
              (note) =>
                note.channel !== 9 && note.pitch >= VOCAL_MIN_PITCH && note.pitch <= VOCAL_MAX_PITCH,
            ).length -
              a.notes.filter(
                (note) =>
                  note.channel !== 9 && note.pitch >= VOCAL_MIN_PITCH && note.pitch <= VOCAL_MAX_PITCH,
              ).length,
        )[0]
      : [...candidates].sort((a, b) => {
          const aDrums = a.notes.every((n) => n.channel === 9) ? 1 : 0;
          const bDrums = b.notes.every((n) => n.channel === 9) ? 1 : 0;
          return aDrums - bDrums || b.notes.length - a.notes.length;
        })[0]);

  const trackName = chosen.name || `Track ${chosen.index + 1}`;

  if (isVocals) {
    const part = vocalPartFromTrack(chosen, file.ppq, resolution);
    const fallback = part.lyricEvents === 0 ? fileLyrics(file, resolution) : { events: [], words: 0 };
    const events =
      fallback.words > 0
        ? part.notes.length
          ? buildVocalTrackEvents(fallback.events, part.notes, {
              resolution,
              extraSpans: phraseSpansFromEvents(part.events),
            })
          : fallback.events
        : part.events;
    const lyricEvents = part.lyricEvents > 0 ? part.lyricEvents : fallback.words;
    if (!part.notes.length && !events.length) {
      throw new Error(`"${trackName}" has no vocal notes or lyrics to convert to vocals.`);
    }
    const split = splitOverlappingVocalNotes(part.notes);
    return {
      notes: split.notes,
      harmonyNotes: split.moved.length ? split.moved : undefined,
      events,
      bpms,
      timeSigs,
      stats: {
        inputNotes: chosen.notes.length,
        chartedNotes: split.notes.length,
        chords: 0,
        skippedFast: 0,
        trackName,
        mapping: "pitch",
        openNotes: 0,
        instrument,
        lyricEvents,
        movedToHarmony: split.moved.length,
      },
    };
  }

  const ownLyrics = midiTrackLyrics(chosen);
  const guideLyrics = ownLyrics.length
    ? lyricsEventsFromTexts(chosen, file.ppq, resolution)
    : fileLyrics(file, resolution);

  const rawNotes = isProKeys
    ? chosen.notes.filter((note) => note.pitch >= 10 && note.pitch <= 108)
    : chosen.notes;
  if (!rawNotes.length) {
    throw new Error(`"${trackName}" has no notes to chart.`);
  }
  const drumSource = isDrums && rawNotes.every((n) => n.channel === 9);

  const byTick = new Map<number, { voices: Voice[]; endTick: number; midiTick: number }>();
  for (const note of rawNotes) {
    const tick = Math.max(0, Math.round(note.startTick * scale));
    const voice: Voice = { pitch: note.pitch, tab: note.tab };
    const entry = byTick.get(tick);
    if (entry) {
      const duplicate = entry.voices.some(
        (existing) =>
          existing.pitch === voice.pitch && existing.tab?.string === voice.tab?.string,
      );
      if (!duplicate) entry.voices.push(voice);
      entry.endTick = Math.max(entry.endTick, Math.round(note.endTick * scale));
    } else {
      byTick.set(tick, {
        voices: [voice],
        endTick: Math.round(note.endTick * scale),
        midiTick: note.startTick,
      });
    }
  }

  let attacks: Attack[] = [...byTick.entries()]
    .map(([tick, entry]) => ({
      tick,
      midiTick: entry.midiTick,
      seconds: tickToSeconds(file.tempos, file.ppq, entry.midiTick),
      voices: [...entry.voices].sort((a, b) => a.pitch - b.pitch),
      durationTicks: Math.max(0, entry.endTick - tick),
    }))
    .sort((a, b) => a.tick - b.tick);

  const minSeconds = 1 / Math.max(0.5, options.maxNotesPerSecond);
  let skippedFast = 0;
  let lastSeconds = -Infinity;
  attacks = attacks.filter((attack) => {
    if (attack.seconds - lastSeconds < minSeconds - 1e-6) {
      skippedFast += 1;
      return false;
    }
    lastSeconds = attack.seconds;
    return true;
  });

  const snapped = new Map<number, Attack>();
  for (const attack of attacks) {
    const tick = Math.max(
      0,
      snapTick(attack.tick, resolution, options.quantizeDenominator),
    );
    const existing = snapped.get(tick);
    if (existing) {
      for (const voice of attack.voices) {
        const duplicate = existing.voices.some(
          (current) =>
            current.pitch === voice.pitch && current.tab?.string === voice.tab?.string,
        );
        if (!duplicate) existing.voices.push(voice);
      }
      existing.voices.sort((a, b) => a.pitch - b.pitch);
      existing.durationTicks = Math.max(existing.durationTicks, attack.durationTicks);
    } else {
      snapped.set(tick, { ...attack, tick, voices: [...attack.voices] });
    }
  }
  const ordered = [...snapped.values()].sort((a, b) => a.tick - b.tick);

  if (isProKeys) {
    const maxChord = Math.max(1, Math.min(10, Math.round(options.maxSimultaneous)));
    const sustainMinTicks = options.sustainMinBeats * resolution;
    const sustainGapTicks = options.sustainGapBeats * resolution;
    const keys: Note[] = [];
    let chordCount = 0;
    for (const attack of ordered) {
      const hitKeys = [
        ...new Set(
          attack.voices.map((voice) => foldProKeysPitch(voice.pitch) - PRO_KEYS_MIN_PITCH),
        ),
      ].sort((a, b) => a - b);
      const kept = hitKeys.slice(Math.max(0, hitKeys.length - maxChord));
      if (kept.length > 1) chordCount += 1;
      const length =
        attack.durationTicks >= sustainMinTicks && attack.durationTicks > 0
          ? Math.max(0, Math.round(attack.durationTicks - sustainGapTicks))
          : 0;
      for (const key of kept) {
        keys.push({ id: uid(), tick: attack.tick, type: key, length });
      }
    }
    const nextTickByKey = new Map<number, number>();
    for (let i = keys.length - 1; i >= 0; i--) {
      const note = keys[i];
      const next = nextTickByKey.get(note.type);
      if (next != null && note.length > 0) {
        note.length = Math.max(0, Math.min(note.length, next - note.tick - 1));
      }
      nextTickByKey.set(note.type, note.tick);
    }
    const timing = new Timing(resolution, bpms, timeSigs);
    const finalNotes = simplifyNotesFor(instrument, keys, options.target, {
      resolution,
      bpmAtTick: (tick) => timing.bpmAtTick(tick),
    });
    return {
      notes: finalNotes,
      events: guideLyrics.events,
      bpms,
      timeSigs,
      stats: {
        inputNotes: chosen.notes.length,
        chartedNotes: finalNotes.length,
        chords: chordCount,
        skippedFast,
        trackName,
        mapping: "pitch",
        openNotes: 0,
        instrument,
        lyricEvents: guideLyrics.words,
        movedToHarmony: 0,
      },
    };
  }

  const allPitches = ordered
    .flatMap((a) => a.voices.map((voice) => voice.pitch))
    .sort((a, b) => a - b);
  const percentile = (p: number): number => {
    if (!allPitches.length) return 60;
    const idx = Math.min(allPitches.length - 1, Math.max(0, Math.round((allPitches.length - 1) * p)));
    return allPitches[idx];
  };
  const low = percentile(0.05);
  const high = percentile(0.95);
  const spread = Math.max(1, high - low);

  const laneOrder = isGhl ? [0, 1, 2, 3, 4, 8] : [0, 1, 2, 3, 4];
  const maxLane = laneOrder.length - 1;
  const laneFor = (pitch: number): number => {
    const normalized = (pitch - low) / spread;
    return Math.min(maxLane, Math.max(0, Math.round(normalized * maxLane)));
  };

  const tabNotes = rawNotes.filter((note) => note.tab);
  const tabCoverage = rawNotes.length ? tabNotes.length / rawNotes.length : 0;
  const requestedMapping = options.laneMapping ?? (tabCoverage >= 0.8 ? "tab" : "pitch");
  const mapping: LaneMapping =
    !isDrums && requestedMapping === "tab" && tabNotes.length ? "tab" : "pitch";

  const stringOpenPitch = new Map<number, number>();
  for (const note of tabNotes) {
    if (note.tab) stringOpenPitch.set(note.tab.string, note.tab.openPitch);
  }
  const strings = [...stringOpenPitch.keys()].sort(
    (a, b) => stringOpenPitch.get(a)! - stringOpenPitch.get(b)!,
  );
  const stringRank = new Map(strings.map((string, index) => [string, index]));
  const frets = tabNotes.map((note) => note.tab!.fret).sort((a, b) => a - b);
  const fretAt = (p: number): number => {
    if (!frets.length) return 0;
    const index = Math.min(frets.length - 1, Math.max(0, Math.round((frets.length - 1) * p)));
    return frets[index];
  };
  const fretLow = fretAt(0.05);
  const fretHigh = fretAt(0.95);
  const stringWeight = strings.length >= 6 ? 0.6 : strings.length === 5 ? 0.7 : 0.75;
  const laneForTab = (tab: NonNullable<MidiNote["tab"]>): number => {
    const fretPosition =
      fretHigh > fretLow
        ? Math.min(1, Math.max(0, (tab.fret - fretLow) / (fretHigh - fretLow)))
        : 0.5;
    if (strings.length <= 1) {
      return Math.min(maxLane, Math.max(0, Math.round(fretPosition * maxLane)));
    }
    const rank = stringRank.get(tab.string) ?? 0;
    const stringPosition = rank / (strings.length - 1);
    const position = stringWeight * stringPosition + (1 - stringWeight) * fretPosition;
    return Math.min(maxLane, Math.max(0, Math.round(position * maxLane)));
  };

  const ignoreGapTicks = options.minNoteGapBeats * resolution;
  const sustainMinTicks = options.sustainMinBeats * resolution;
  const sustainGapTicks = options.sustainGapBeats * resolution;
  const maxChord = Math.max(1, Math.min(5, Math.round(options.maxSimultaneous)));

  const notes: Note[] = [];
  let prevLane = 2;
  let prevPitch = allPitches.length ? allPitches[Math.floor(allPitches.length / 2)] : 60;
  let prevTick = -Infinity;
  let chordCount = 0;
  let openNotes = 0;

  for (let i = 0; i < ordered.length; i++) {
    const attack = ordered[i];
    const primaryVoice = attack.voices[Math.round((attack.voices.length - 1) / 2)];
    const primaryPitch = primaryVoice.pitch;

    if (drumSource) {
      const hits: DrumHit[] = [];
      const seenTypes = new Set<number>();
      for (const voice of attack.voices) {
        const hit = drumHitForPitch(voice.pitch);
        if (seenTypes.has(hit.type)) continue;
        seenTypes.add(hit.type);
        hits.push(hit);
      }
      hits.sort((a, b) => a.type - b.type);
      const kept = hits.slice(0, maxChord);
      if (kept.length > 1) chordCount += 1;
      for (const hit of kept) {
        const note: Note = { id: uid(), tick: attack.tick, type: hit.type, length: 0 };
        if (hit.type >= 2) note.cymbal = hit.cymbal === true;
        if (hit.doubleKick) note.doubleKick = true;
        notes.push(note);
      }
      prevPitch = primaryPitch;
      prevTick = attack.tick;
      continue;
    }

    const ascending = primaryPitch > prevPitch;
    const descending = primaryPitch < prevPitch;

    let lanes: number[] = [];
    if (mapping === "tab") {
      const tabLanes = attack.voices.map((voice) =>
        voice.tab ? laneForTab(voice.tab) : laneFor(voice.pitch),
      );
      lanes = attack.voices.length > 1 ? spreadTabChord(attack.voices, tabLanes, maxLane) : tabLanes;
      if (
        lanes.length === 1 &&
        lanes[0] === prevLane &&
        attack.tick - prevTick < ignoreGapTicks
      ) {
        if (ascending) lanes[0] = Math.min(maxLane, lanes[0] + 1);
        else if (descending) lanes[0] = Math.max(0, lanes[0] - 1);
        else lanes[0] = lanes[0] === maxLane ? maxLane - 1 : lanes[0] + 1;
      }
    } else {
      for (const voice of attack.voices) {
        let lane = laneFor(voice.pitch);
        if (ascending) lane = Math.max(lane, prevLane);
        else if (descending) lane = Math.min(lane, prevLane);

        if (
          lane === prevLane &&
          attack.voices.length === 1 &&
          attack.tick - prevTick < ignoreGapTicks
        ) {
          if (ascending) lane = Math.min(maxLane, lane + 1);
          else if (descending) lane = Math.max(0, lane - 1);
          else lane = lane === maxLane ? maxLane - 1 : lane + 1;
        }
        lanes.push(lane);
      }
    }

    lanes = [...new Set(lanes)].sort((a, b) => a - b);
    if (lanes.length > maxChord) lanes = lanes.slice(lanes.length - maxChord);
    if (lanes.length > 1) chordCount += 1;

    const openVoice = attack.voices.length === 1 ? attack.voices[0].tab : undefined;
    if (
      mapping === "tab" &&
      openVoice != null &&
      openVoice.fret === 0 &&
      strings.length > 0 &&
      openVoice.string === strings[0]
    ) {
      lanes = [7];
      openNotes += 1;
    }

    const nextTick = ordered[i + 1]?.tick ?? Number.POSITIVE_INFINITY;
    let length = 0;
    if (!isDrums && attack.durationTicks >= sustainMinTicks) {
      length = Math.round(attack.durationTicks - sustainGapTicks);
      length = Math.min(length, nextTick - attack.tick - 1);
      length = Math.max(0, length);
    }

    for (const lane of lanes) {
      if (isDrums) {
        if (lane === 7) continue;
        const hit = MELODIC_DRUM_LANES[lane] ?? MELODIC_DRUM_LANES[2];
        const note: Note = { id: uid(), tick: attack.tick, type: hit.type, length: 0 };
        if (hit.type >= 2) note.cymbal = hit.cymbal === true;
        notes.push(note);
        continue;
      }
      notes.push({
        id: uid(),
        tick: attack.tick,
        type: lane === 7 ? 7 : laneOrder[lane] ?? lane,
        length,
      });
    }

    prevLane = lanes[lanes.length - 1] === 7 ? 2 : lanes[lanes.length - 1] ?? prevLane;
    prevPitch = primaryPitch;
    prevTick = attack.tick;
  }

  const timing = new Timing(resolution, bpms, timeSigs);
  const finalNotes = simplifyNotesFor(instrument, notes, options.target, {
    resolution,
    bpmAtTick: (tick) => timing.bpmAtTick(tick),
  });

  return {
    notes: finalNotes,
    events: guideLyrics.events,
    bpms,
    timeSigs,
    stats: {
      inputNotes: chosen.notes.length,
      chartedNotes: finalNotes.length,
      chords: chordCount,
      skippedFast,
      trackName,
      mapping,
      openNotes,
      instrument,
      lyricEvents: guideLyrics.words,
      movedToHarmony: 0,
    },
  };
}
