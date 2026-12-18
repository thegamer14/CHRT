import type { Chart, Difficulty, InstrumentId, Note } from "./types";
import { lyricLines } from "./lyrics";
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

  const anyOpens = chart.tracks.some((track) => track.notes.some((note) => note.type === 7));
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

      for (const note of track.notes) {
        const pitch = pitchForNote(note, instrument, difficulty);
        if (pitch == null) continue;
        const velocity = note.dynamic === "accent" ? 127 : note.dynamic === "ghost" ? 1 : 100;
        events.push(noteOn(note.tick, pitch, velocity));
        if (note.length > 0) events.push(noteOff(note.tick + note.length, pitch));

        if (isDrums && note.type >= 2 && note.type <= 4 && note.cymbal === false) {
          const tomPitch = 110 + (note.type - 2);
          events.push(noteOn(note.tick, tomPitch, 100));
          events.push(noteOff(note.tick + Math.max(1, note.length), tomPitch));
        }

        if (!isDrums && !instrument.startsWith("ghl")) {
          if (note.force === "hopo") events.push(noteOn(note.tick, 101, 100));
          if (note.force === "tap") events.push(noteOn(note.tick, 104, 100));
        }
      }

      for (const phrase of track.phrases) {
        const pitch = phrase.kind === "starpower" ? 116 : 120;
        if (phrase.kind === "roll1" || phrase.kind === "roll2") continue;
        events.push(noteOn(phrase.tick, pitch, 100));
        events.push(noteOff(phrase.tick + Math.max(1, phrase.length), pitch));
      }

      for (const event of track.events) {
        if (/^solo$/i.test(event.text.trim())) {
          const end = track.events.find(
            (candidate) => candidate.tick >= event.tick && /^soloend$/i.test(candidate.text.trim()),
          );
          const endTick = end ? end.tick : event.tick + 1;
          events.push(noteOn(event.tick, 103, 100));
          events.push(noteOff(Math.max(event.tick + 1, endTick), 103));
        }
      }
    }

    trackBytes.push(buildTrack(partName, events));
  }

  if (options.includeLyrics !== false) {
    const lines = lyricLines(chart);
    if (lines.length) {
      const events: RawEvent[] = [];
      for (const line of lines) {
        events.push(noteOn(line.startTick, 105, 100));
        events.push(noteOff(Math.max(line.startTick + 1, line.endTick), 105));
        for (const word of line.words) {
          const bytes = ascii(word.text);
          events.push({
            tick: word.tick,
            order: 1,
            data: [0xff, 0x05, ...vlq(bytes.length), ...bytes],
          });
        }
      }
      trackBytes.push(buildTrack("PART VOCALS", events));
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
  return chart.tracks.some((track) => track.notes.length > 0) || lyricLines(chart).length > 0;
}
