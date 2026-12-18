import { midiTempoToBpm, tickToSeconds, type MidiFile, type MidiNote, type MidiTrack } from "./midi";
import { simplifyNotesFor } from "./simplify";
import { snapTick, Timing } from "./timing";
import type { BpmPoint, ChartEvent, Difficulty, InstrumentId, Note, TimeSigPoint } from "./types";
import { uid } from "./types";

export interface MidiTrackInfo {
  index: number;
  name: string;
  noteCount: number;
  isDrumChannel: boolean;
  lyricCount: number;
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
  };
}

export function listMidiTracks(file: MidiFile): MidiTrackInfo[] {
  return file.tracks.map((track) => ({
    index: track.index,
    name: track.name || `Track ${track.index + 1}`,
    noteCount: track.notes.length,
    isDrumChannel: track.notes.length > 0 && track.notes.every((n) => n.channel === 9),
    lyricCount: track.texts.filter((event) => event.kind === "lyric" && event.text.trim()).length,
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

  for (const request of requests) {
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
      tracks.push({
        instrument: request.instrument,
        notes: result.notes,
        events: result.events,
        trackName: result.stats.trackName,
      });
    } catch (cause) {
      skipped.push({
        instrument: request.instrument,
        reason: cause instanceof Error ? cause.message : "could not be charted",
      });
    }
  }

  return { tracks, bpms, timeSigs, skipped };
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

interface VocalLine {
  start: number;
  end: number;
  words: { tick: number; text: string }[];
}

function vocalEventsFromTrack(track: MidiTrack, ppq: number, resolution: number): ChartEvent[] {
  const scale = resolution / ppq;
  const lyrics = track.texts
    .filter((event) => event.kind === "lyric" && event.text.trim())
    .map((event) => ({
      tick: Math.max(0, Math.round(event.tick * scale)),
      text: event.text.trim(),
    }))
    .sort((a, b) => a.tick - b.tick);
  if (!lyrics.length) return [];

  const spans = track.notes
    .filter((note) => note.pitch === 105)
    .map((note) => ({
      start: Math.max(0, Math.round(note.startTick * scale)),
      end: Math.max(1, Math.round(Math.max(note.endTick, note.startTick + 1) * scale)),
    }))
    .sort((a, b) => a.start - b.start);

  const spanLines: VocalLine[] = spans.map((span) => ({
    start: span.start,
    end: span.end,
    words: [],
  }));
  const plainLines: VocalLine[] = [];
  for (const word of lyrics) {
    const spanIndex = spans.findIndex((span) => word.tick >= span.start && word.tick < span.end);
    if (spanIndex >= 0) {
      spanLines[spanIndex].words.push(word);
      continue;
    }
    const last = plainLines[plainLines.length - 1];
    if (last && word.tick - last.words[last.words.length - 1].tick < resolution * 4) {
      last.words.push(word);
      last.end = word.tick + Math.round(resolution / 2);
    } else {
      plainLines.push({
        start: word.tick,
        end: word.tick + Math.round(resolution / 2),
        words: [word],
      });
    }
  }

  const lines = [...spanLines, ...plainLines]
    .filter((line) => line.words.length)
    .sort((a, b) => a.start - b.start);
  const events: ChartEvent[] = [];
  for (const line of lines) {
    const lastTick = Math.max(...line.words.map((word) => word.tick));
    events.push({ id: uid("e"), tick: line.start, text: "phrase_start" });
    for (const word of line.words) {
      events.push({ id: uid("e"), tick: word.tick, text: `lyric ${word.text}` });
    }
    events.push({
      id: uid("e"),
      tick: Math.max(line.end, lastTick + 1),
      text: "phrase_end",
    });
  }
  return events;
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

export function autoChartMidi(file: MidiFile, options: AutoChartOptions): AutoChartResult {
  const resolution = options.resolution;
  const scale = resolution / file.ppq;
  const instrument: InstrumentId = options.instrument ?? "guitar";
  const isVocals = instrument === "vocals";
  const isDrums = instrument === "drums";
  const isGhl = instrument.startsWith("ghl");

  const bpms: BpmPoint[] = [];
  if (options.useMidiTempo) {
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
  if (options.useMidiTempo) {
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

  const lyricCount = (track: MidiTrack): number =>
    track.texts.filter((event) => event.kind === "lyric" && event.text.trim()).length;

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
      ? [...candidates].sort((a, b) => lyricCount(b) - lyricCount(a))[0]
      : [...candidates].sort((a, b) => {
          const aDrums = a.notes.every((n) => n.channel === 9) ? 1 : 0;
          const bDrums = b.notes.every((n) => n.channel === 9) ? 1 : 0;
          return aDrums - bDrums || b.notes.length - a.notes.length;
        })[0]);

  const trackName = chosen.name || `Track ${chosen.index + 1}`;

  if (isVocals) {
    const events = vocalEventsFromTrack(chosen, file.ppq, resolution);
    if (!events.length) {
      throw new Error(`"${trackName}" has no lyrics to convert to vocals.`);
    }
    const lyricEvents = events.filter((event) => event.text.startsWith("lyric ")).length;
    return {
      notes: [],
      events,
      bpms,
      timeSigs,
      stats: {
        inputNotes: chosen.notes.length,
        chartedNotes: 0,
        chords: 0,
        skippedFast: 0,
        trackName,
        mapping: "pitch",
        openNotes: 0,
        instrument,
        lyricEvents,
      },
    };
  }

  const rawNotes = chosen.notes;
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
    events: [],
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
      lyricEvents: 0,
    },
  };
}
