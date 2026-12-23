import type { Chart, ChartEvent, Difficulty, InstrumentId, Note, Track } from "./types";
import {
  HARMONY_INSTRUMENTS,
  PRO_KEYS_LANE_SHIFTS,
  PRO_KEYS_MAX_KEY,
  PRO_KEYS_MIN_PITCH,
  VOCAL_MAX_PITCH,
  VOCAL_MIN_PITCH,
} from "./types";
import { isLyricEvent, lyricBody, phraseMarker } from "./lyrics";
import {
  buildVocalTrackEvents,
  mergePhraseSpans,
  phraseSpansFromEvents,
} from "./autochart";
import { normalizeBpms, normalizeTimeSigs } from "./timing";

const DIFFICULTY_INDEX: Record<Difficulty, number> = {
  Easy: 0,
  Medium: 1,
  Hard: 2,
  Expert: 3,
};

const PART_NAMES: Partial<Record<InstrumentId, string>> = {
  guitar: "PART GUITAR",
  bass: "PART BASS",
  rhythm: "PART RHYTHM",
  keys: "PART KEYS",
  ghlGuitar: "PART GUITAR GHL",
  ghlBass: "PART BASS GHL",
  ghlRhythm: "PART RHYTHM GHL",
  drums: "PART DRUMS",
};

const PRO_KEYS_PARTS: { difficulty: Difficulty; name: string }[] = [
  { difficulty: "Expert", name: "PART REAL_KEYS_X" },
  { difficulty: "Hard", name: "PART REAL_KEYS_H" },
  { difficulty: "Medium", name: "PART REAL_KEYS_M" },
  { difficulty: "Easy", name: "PART REAL_KEYS_E" },
];

interface RawEvent {
  tick: number;
  order: number;
  data: number[];
}

function vlq(value: number): number[] {
  const out = [value & 0x7f];
  let rest = value >> 7;
  while (rest > 0) {
    out.unshift((rest & 0x7f) | 0x80);
    rest >>= 7;
  }
  return out;
}

function ascii(text: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) out.push(text.charCodeAt(i) & 0xff);
  return out;
}

function metaText(tick: number, text: string, order = 1): RawEvent {
  const bytes = ascii(text);
  return { tick, order, data: [0xff, 0x01, ...vlq(bytes.length), ...bytes] };
}

function metaName(text: string): number[] {
  const bytes = ascii(text);
  return [0xff, 0x03, ...vlq(bytes.length), ...bytes];
}

function noteOn(tick: number, pitch: number, velocity = 100): RawEvent {
  return { tick, order: 2, data: [0x90, pitch & 0x7f, Math.min(127, Math.max(1, velocity))] };
}

function noteOff(tick: number, pitch: number): RawEvent {
  return { tick, order: 0, data: [0x80, pitch & 0x7f, 64] };
}

function buildTrack(name: string, events: RawEvent[]): number[] {
  const bytes: number[] = [0x00, ...metaName(name)];
  const sorted = [...events].sort((a, b) => a.tick - b.tick || a.order - b.order);
  let last = 0;
  const body: number[] = [];
  for (const event of sorted) {
    const tick = Math.max(0, Math.round(event.tick));
    body.push(...vlq(tick - last));
    body.push(...event.data);
    last = tick;
  }
  body.push(0x00, 0xff, 0x2f, 0x00);
  bytes.push(...body);
  return bytes;
}

function chunk(bytes: number[]): number[] {
  const header = [0x4d, 0x54, 0x72, 0x6b];
  const size = bytes.length;
  return [
    ...header,
    (size >> 24) & 0xff,
    (size >> 16) & 0xff,
    (size >> 8) & 0xff,
    size & 0xff,
    ...bytes,
  ];
}

function pitchForNote(note: Note, instrument: InstrumentId, difficulty: Difficulty): number | null {
  const index = DIFFICULTY_INDEX[difficulty];

  if (instrument === "drums") {
    const base = 60 + index * 12;
    if (note.doubleKick) return base - 1;
    if (note.type < 0 || note.type > 4) return null;
    return base + note.type;
  }

  if (instrument.startsWith("ghl")) {
    const base = 59 + index * 12;
    if (note.type === 7) return base - 1;
    const lane = [0, 1, 2, 3, 4, 8].indexOf(note.type);
    return lane < 0 ? null : base + lane;
  }

  const base = 60 + index * 12;
  if (note.type === 7) return base - 1;
  if (note.type < 0 || note.type > 4) return null;
  return base + note.type;
}

function velocityForNote(note: Note): number {
  return note.dynamic === "accent" ? 127 : note.dynamic === "ghost" ? 1 : 100;
}

function pushPairedNotes(
  events: RawEvent[],
  notes: Note[],
  pitchOf: (note: Note) => number | null,
  lengthOf: (note: Note) => number,
  velocityOf: (note: Note) => number = () => 100,
): void {
  const sorted = [...notes].sort(
    (a, b) => Math.round(a.tick) - Math.round(b.tick) || a.type - b.type || b.length - a.length,
  );
  const grouped = new Map<number, { tick: number; end: number; velocity: number }[]>();
  for (const note of sorted) {
    const pitch = pitchOf(note);
    if (pitch == null || pitch < 0 || pitch > 127) continue;
    const tick = Math.max(0, Math.round(note.tick));
    const end = tick + Math.max(1, Math.round(lengthOf(note)));
    const list = grouped.get(pitch) ?? [];
    const existing = list.find((entry) => entry.tick === tick);
    if (existing) {
      existing.end = Math.max(existing.end, end);
      continue;
    }
    list.push({ tick, end, velocity: velocityOf(note) });
    grouped.set(pitch, list);
  }
  for (const [pitch, list] of grouped) {
    list.sort((a, b) => a.tick - b.tick);
    for (let i = 0; i < list.length; i++) {
      const entry = list[i];
      const next = list[i + 1];
      let end = entry.end;
      if (next && end > next.tick) end = next.tick;
      if (end <= entry.tick) end = entry.tick + 1;
      events.push(noteOn(entry.tick, pitch, entry.velocity));
      events.push(noteOff(end, pitch));
    }
  }
}

function pushPhraseNote(events: RawEvent[], tick: number, pitch: number, length: number): void {
  const start = Math.max(0, Math.round(tick));
  const end = Math.max(start + 1, start + Math.round(length));
  events.push(noteOn(start, pitch, 100));
  events.push(noteOff(end, pitch));
}

interface VocalSpan {
  start: number;
  end: number;
}

interface VocalWord {
  tick: number;
  text: string;
}

interface VocalEventData {
  spans: VocalSpan[];
  words: VocalWord[];
}

function vocalEventsData(source: ChartEvent[]): VocalEventData {
  const sorted = [...source].sort((a, b) => a.tick - b.tick);
  const spans: VocalSpan[] = [];
  let open: VocalSpan | null = null;
  for (const event of sorted) {
    const marker = phraseMarker(event.text);
    if (marker === "start") {
      if (open) spans.push(open);
      open = { start: Math.max(0, Math.round(event.tick)), end: Math.max(0, Math.round(event.tick)) };
    } else if (marker === "end" && open) {
      open.end = Math.max(open.start, Math.round(event.tick));
      spans.push(open);
      open = null;
    }
  }
  if (open) {
    const lastWord = sorted.filter((event) => isLyricEvent(event.text) && event.tick >= open!.start).pop();
    open.end = Math.max(open.start, lastWord?.tick ?? open.start);
    spans.push(open);
  }
  const cleanedSpans: VocalSpan[] = [];
  for (const span of spans) {
    const cleaned = { start: span.start, end: Math.max(span.start + 1, span.end) };
    const last = cleanedSpans[cleanedSpans.length - 1];
    if (last && cleaned.start < last.end) {
      last.end = Math.max(last.end, cleaned.end);
    } else {
      cleanedSpans.push(cleaned);
    }
  }
  const seenTicks = new Set<number>();
  const words: VocalWord[] = [];
  for (const event of sorted) {
    if (!isLyricEvent(event.text)) continue;
    const text = lyricBody(event.text).trim();
    if (!text) continue;
    const tick = Math.max(0, Math.round(event.tick));
    if (seenTicks.has(tick)) continue;
    seenTicks.add(tick);
    words.push({ tick, text });
  }
  return { spans: cleanedSpans, words };
}

function addSlideMark(text: string): string {
  let start = text.length;
  while (start > 0 && "+#^*%$/".includes(text[start - 1])) start -= 1;
  const tail = text.slice(start);
  if (tail.includes("+")) return text;
  return `${text.slice(0, start)}+${tail}`;
}

function hiddenWord(text: string): string {
  return text.endsWith("$") ? text : `${text}$`;
}

function pushVocalTrack(
  trackBytes: number[][],
  name: string,
  data: VocalEventData,
  notes: Note[],
  writePhrases: boolean,
): void {
  const validNotes = notes.filter(
    (note) => note.type >= 0 && note.type <= VOCAL_MAX_PITCH - VOCAL_MIN_PITCH,
  );
  if (!validNotes.length && !data.words.length && !(writePhrases && data.spans.length)) return;
  const events: RawEvent[] = [];
  if (writePhrases) {
    for (const span of data.spans) {
      events.push(noteOn(span.start, 105, 100));
      events.push(noteOff(Math.max(span.start + 1, span.end), 105));
    }
  }
  const words = data.words.map((word) => ({ ...word }));
  const slideTicks = new Set<number>();
  for (const note of validNotes) {
    if (note.slide) slideTicks.add(Math.max(0, Math.round(note.tick)));
  }
  for (const tick of slideTicks) {
    const atTick = words.find((word) => word.tick === tick);
    if (atTick) {
      atTick.text = addSlideMark(atTick.text);
    } else {
      words.push({ tick, text: "+" });
    }
  }
  words.sort((a, b) => a.tick - b.tick);
  for (const word of words) {
    const bytes = ascii(word.text);
    events.push({
      tick: word.tick,
      order: 1,
      data: [0xff, 0x05, ...vlq(bytes.length), ...bytes],
    });
  }
  pushPairedNotes(
    events,
    validNotes,
    (note) => VOCAL_MIN_PITCH + Math.round(note.type),
    (note) => note.length,
  );
  trackBytes.push(buildTrack(name, events));
}

function proKeysShiftBase(key: number, upcoming: number[]): number {
  let best = PRO_KEYS_LANE_SHIFTS[0];
  let bestRun = -1;
  let bestDistance = Infinity;
  for (const base of PRO_KEYS_LANE_SHIFTS) {
    if (key < base || key > base + 16) continue;
    let run = 0;
    for (const next of upcoming) {
      if (next < base || next > base + 16) break;
      run += 1;
    }
    const distance = Math.abs(base - key);
    if (run > bestRun || (run === bestRun && distance < bestDistance)) {
      best = base;
      bestRun = run;
      bestDistance = distance;
    }
  }
  return best;
}

function pushProKeysTracks(chart: Chart, trackBytes: number[][]): void {
  for (const { difficulty, name } of PRO_KEYS_PARTS) {
    const track = chart.tracks.find(
      (candidate) => candidate.instrument === "proKeys" && candidate.difficulty === difficulty,
    );
    if (!track || !track.notes.length) continue;
    const noteList = [...track.notes]
      .map((note) => ({
        id: note.id,
        tick: Math.max(0, Math.round(note.tick)),
        type: Math.min(PRO_KEYS_MAX_KEY, Math.max(0, Math.round(note.type))),
        length: Math.max(0, Math.round(note.length)),
      }))
      .sort((a, b) => a.tick - b.tick || a.type - b.type);
    if (!noteList.length) continue;
    const events: RawEvent[] = [];
    const shiftPoints: { tick: number; base: number }[] = [];
    const allowShifts = difficulty === "Expert" || difficulty === "Hard";
    if (allowShifts) {
      const keys = noteList.map((note) => note.type);
      let base = proKeysShiftBase(keys[0], keys);
      shiftPoints.push({ tick: 0, base });
      noteList.forEach((note, index) => {
        if (note.type < base || note.type > base + 16) {
          base = proKeysShiftBase(note.type, keys.slice(index));
          const last = shiftPoints[shiftPoints.length - 1];
          if (!last || last.tick !== note.tick || last.base !== base) {
            shiftPoints.push({ tick: note.tick, base });
          }
        }
      });
    } else {
      let bestBase = PRO_KEYS_LANE_SHIFTS[0];
      let bestCover = -1;
      for (const base of PRO_KEYS_LANE_SHIFTS) {
        const cover = noteList.filter((note) => note.type >= base && note.type <= base + 16).length;
        if (cover > bestCover) {
          bestCover = cover;
          bestBase = base;
        }
      }
      shiftPoints.push({ tick: 0, base: bestBase });
    }
    for (const point of shiftPoints) {
      events.push(noteOn(point.tick, point.base, 100));
      events.push(noteOff(point.tick + 1, point.base));
    }
    pushPairedNotes(
      events,
      noteList,
      (note) => PRO_KEYS_MIN_PITCH + note.type,
      (note) => note.length,
    );
    trackBytes.push(buildTrack(name, events));
  }
}

export interface MidiWriteOptions {
  includeLyrics?: boolean;
}

export function writeMidi(chart: Chart, options: MidiWriteOptions = {}): ArrayBuffer {
  const ppq = chart.resolution;
  const trackBytes: number[][] = [];

  const tempoEvents: RawEvent[] = [];
  for (const point of normalizeBpms(chart.bpms)) {
    const usPerQuarter = Math.round(60_000_000 / Math.max(1, point.bpm));
    tempoEvents.push({
      tick: point.tick,
      order: 1,
      data: [
        0xff,
        0x51,
        0x03,
        (usPerQuarter >> 16) & 0xff,
        (usPerQuarter >> 8) & 0xff,
        usPerQuarter & 0xff,
      ],
    });
  }
  for (const sig of normalizeTimeSigs(chart.timeSigs)) {
    tempoEvents.push({
      tick: sig.tick,
      order: 2,
      data: [0xff, 0x58, 0x04, sig.numerator, Math.round(Math.log2(sig.denominator)), 24, 8],
    });
  }
  trackBytes.push(buildTrack("Tempo", tempoEvents));

  const anyOpens = chart.tracks.some(
    (track) =>
      (track.instrument === "guitar" ||
        track.instrument === "bass" ||
        track.instrument === "rhythm" ||
        track.instrument === "keys") &&
      track.notes.some((note) => note.type === 7),
  );
  const hasOpensEvent = chart.events.some((event) => /^ENHANCED_OPENS$/i.test(event.text.trim()));
  const eventEvents: RawEvent[] = [];
  for (const event of chart.events) {
    const text = event.text.trim();
    if (
      /^section\s+/i.test(text) ||
      /^(coda|end)$/i.test(text) ||
      /^(ENHANCED_OPENS|ENABLE_CHART_DYNAMICS)$/i.test(text)
    ) {
      eventEvents.push(metaText(event.tick, text, 1));
    }
  }
  if (anyOpens && !hasOpensEvent) {
    eventEvents.push(metaText(0, "ENHANCED_OPENS", 1));
  }
  trackBytes.push(buildTrack("EVENTS", eventEvents));

  for (const instrument of Object.keys(PART_NAMES) as InstrumentId[]) {
    const partName = PART_NAMES[instrument];
    if (!partName) continue;
    const tracks = chart.tracks.filter((track) => track.instrument === instrument);
    if (!tracks.some((track) => track.notes.length || track.phrases.length || track.events.length)) {
      continue;
    }

    const events: RawEvent[] = [];
    const isDrums = instrument === "drums";
    const needsDynamics = isDrums && tracks.some((track) => track.notes.some((n) => n.dynamic));
    if (needsDynamics) events.push(metaText(0, "ENABLE_CHART_DYNAMICS"));

    for (const track of tracks) {
      const difficulty = track.difficulty;
      const openNotes = track.notes.filter((note) => note.type === 7);
      if (openNotes.length && !instrument.startsWith("ghl")) {
        events.push(metaText(0, "ENHANCED_OPENS"));
      }

      pushPairedNotes(
        events,
        track.notes,
        (note) => pitchForNote(note, instrument, difficulty),
        (note) => note.length,
        velocityForNote,
      );

      if (isDrums) {
        const greenToms = track.notes.filter(
          (note) => note.type >= 2 && note.type <= 4 && note.cymbal === false,
        );
        pushPairedNotes(
          events,
          greenToms,
          (note) => 110 + (note.type - 2),
          (note) => note.length,
        );
      }

      if (!isDrums && !instrument.startsWith("ghl")) {
        pushPairedNotes(
          events,
          track.notes.filter((note) => note.force === "hopo"),
          () => 101,
          (note) => Math.max(1, note.length),
        );
        pushPairedNotes(
          events,
          track.notes.filter((note) => note.force === "tap"),
          () => 104,
          (note) => Math.max(1, note.length),
        );
      }

      for (const phrase of track.phrases) {
        if (phrase.kind === "roll1" || phrase.kind === "roll2") continue;
        const pitch = phrase.kind === "starpower" ? 116 : 120;
        pushPhraseNote(events, phrase.tick, pitch, phrase.length);
      }

      for (const event of track.events) {
        if (!/^solo$/i.test(event.text.trim())) continue;
        const end = track.events.find(
          (candidate) => candidate.tick >= event.tick && /^soloend$/i.test(candidate.text.trim()),
        );
        const endTick = end ? end.tick : event.tick + 1;
        events.push(noteOn(event.tick, 103, 100));
        events.push(noteOff(Math.max(event.tick + 1, endTick), 103));
      }
    }

    trackBytes.push(buildTrack(partName, events));
  }

  pushProKeysTracks(chart, trackBytes);

  if (options.includeLyrics !== false) {
    const leadNotes = chart.tracks.find(
      (track) => track.instrument === "vocals" && track.difficulty === "Expert",
    )?.notes ?? [];
    const validVocalNotes = (notes: Note[]): Note[] =>
      notes.filter((note) => note.type >= 0 && note.type <= VOCAL_MAX_PITCH - VOCAL_MIN_PITCH);
    const leadValidNotes = validVocalNotes(leadNotes);
    const leadNoteTicks = new Set(leadValidNotes.map((note) => Math.max(0, Math.round(note.tick))));
    const harmonyTracks = HARMONY_INSTRUMENTS.map((id, index) => {
      const track = chart.tracks.find(
        (candidate) => candidate.instrument === id && candidate.difficulty === "Expert",
      );
      if (!track) return null;
      return { index, track, notes: validVocalNotes(track.notes) };
    }).filter((entry): entry is { index: number; track: Track; notes: Note[] } => entry !== null);
    const harmonyNoteTicks = new Set<number>();
    for (const entry of harmonyTracks) {
      for (const note of entry.notes) harmonyNoteTicks.add(Math.max(0, Math.round(note.tick)));
    }
    const leadEvents = buildVocalTrackEvents(chart.events, leadValidNotes, {
      resolution: chart.resolution,
      dropTicks:
        leadValidNotes.length > 0
          ? new Set([...harmonyNoteTicks].filter((tick) => !leadNoteTicks.has(tick)))
          : undefined,
    });
    const leadData = vocalEventsData(leadEvents);
    pushVocalTrack(trackBytes, "PART VOCALS", leadData, leadValidNotes, true);

    if (
      harmonyTracks.some(
        (entry) => entry.notes.length || entry.track.events.length || entry.track.phrases.length,
      )
    ) {
      const harm2Notes = harmonyTracks.find((entry) => entry.index === 1)?.notes ?? [];
      const harm3Notes = harmonyTracks.find((entry) => entry.index === 2)?.notes ?? [];
      const baseSpans = mergePhraseSpans([
        ...phraseSpansFromEvents(chart.events),
        ...harmonyTracks.flatMap((entry) => phraseSpansFromEvents(entry.track.events)),
      ]);
      for (const entry of harmonyTracks) {
        const isHarm3 = entry.index === 2;
        const sourceData = vocalEventsData(entry.track.events);
        const fillWords =
          entry.index === 0
            ? leadData.words
            : entry.index === 1 && !sourceData.words.length
              ? leadData.words.map((word) => ({ tick: word.tick, text: hiddenWord(word.text) }))
              : undefined;
        const events = buildVocalTrackEvents(entry.track.events, entry.notes, {
          resolution: chart.resolution,
          extraSpans: isHarm3 ? undefined : baseSpans,
          coverNotes:
            entry.index === 0
              ? [...harm2Notes, ...harm3Notes]
              : entry.index === 1
                ? harm3Notes
                : undefined,
          fillWords,
          phrases: !isHarm3,
        });
        pushVocalTrack(
          trackBytes,
          `HARM${entry.index + 1}`,
          vocalEventsData(events),
          entry.notes,
          !isHarm3,
        );
      }
    }
  }

  const header = [
    ...ascii("MThd"),
    0x00,
    0x00,
    0x00,
    0x06,
    0x00,
    0x01,
    (trackBytes.length >> 8) & 0xff,
    trackBytes.length & 0xff,
    (ppq >> 8) & 0xff,
    ppq & 0xff,
  ];

  const all = [...header];
  for (const track of trackBytes) all.push(...chunk(track));
  return new Uint8Array(all).buffer;
}

export function canWriteMidi(chart: Chart): boolean {
  return (
    chart.tracks.some((track) => track.notes.length > 0 || track.events.length > 0) ||
    chart.events.some((event) => isLyricEvent(event.text))
  );
}
