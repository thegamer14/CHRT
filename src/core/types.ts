
export type Difficulty = "Easy" | "Medium" | "Hard" | "Expert";

export const DIFFICULTIES: Difficulty[] = ["Easy", "Medium", "Hard", "Expert"];

export type InstrumentId =
  | "guitar"
  | "bass"
  | "rhythm"
  | "keys"
  | "proKeys"
  | "ghlGuitar"
  | "ghlBass"
  | "ghlRhythm"
  | "drums"
  | "vocals"
  | "harm1"
  | "harm2"
  | "harm3";

export type InstrumentGroup = "guitar" | "drums" | "vocals";

export interface LaneDef {
  type: number;
  name: string;
  color: string;
  cymbal?: number;
}

export interface InstrumentDef {
  id: InstrumentId;
  name: string;
  short: string;
  group: InstrumentGroup;
  section: string;
  lanes: LaneDef[];
  openType?: number;
  iniKey: string;
  hasNotes: boolean;
}

const GUITAR_COLORS = ["#3ddc60", "#ff4d5a", "#ffd23f", "#3fa9ff", "#ff9330"];
const GUITAR_LANES = GUITAR_COLORS.map((color, index) => ({
  type: index,
  name: ["Green", "Red", "Yellow", "Blue", "Orange"][index],
  color,
}));

const GHL_COLORS = ["#f4f6ff", "#d6dcf2", "#b4bcdb", "#767d99", "#565d78", "#3b4058"];
const GHL_LANES: LaneDef[] = [
  { type: 0, name: "White 1", color: GHL_COLORS[0] },
  { type: 1, name: "White 2", color: GHL_COLORS[1] },
  { type: 2, name: "White 3", color: GHL_COLORS[2] },
  { type: 3, name: "Black 1", color: GHL_COLORS[3] },
  { type: 4, name: "Black 2", color: GHL_COLORS[4] },
  { type: 8, name: "Black 3", color: GHL_COLORS[5] },
];

const KEY_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const BLACK_KEY_PITCH_CLASSES = new Set([1, 3, 6, 8, 10]);

export const VOCAL_MIN_PITCH = 36;
export const VOCAL_MAX_PITCH = 84;
export const PRO_KEYS_MIN_PITCH = 48;
export const PRO_KEYS_MAX_PITCH = 72;
export const PRO_KEYS_MIN_KEY = 0;
export const PRO_KEYS_MAX_KEY = 24;
export const PRO_KEYS_LANE_SHIFTS = [0, 2, 4, 5, 7, 9];

export interface ProKeysSection {
  name: string;
  start: number;
  end: number;
  color: string;
}

export const PRO_KEYS_SECTIONS: ProKeysSection[] = [
  { name: "Red", start: 0, end: 4, color: "#ff4d5a" },
  { name: "Yellow", start: 5, end: 11, color: "#ffd23f" },
  { name: "Blue", start: 12, end: 16, color: "#3fa9ff" },
  { name: "Green", start: 17, end: 23, color: "#3ddc60" },
  { name: "Orange", start: 24, end: 24, color: "#ff9330" },
];

function shadeHex(hex: string, factor: number): string {
  const value = hex.replace("#", "");
  const channels = [0, 2, 4].map((offset) =>
    Math.round(Number.parseInt(value.slice(offset, offset + 2), 16) * factor)
      .toString(16)
      .padStart(2, "0"),
  );
  return `#${channels.join("")}`;
}

export function isBlackKey(key: number): boolean {
  return BLACK_KEY_PITCH_CLASSES.has(((key % 12) + 12) % 12);
}

export function proKeysSection(key: number): ProKeysSection {
  const clamped = Math.min(PRO_KEYS_MAX_KEY, Math.max(PRO_KEYS_MIN_KEY, Math.round(key)));
  return (
    PRO_KEYS_SECTIONS.find((section) => clamped >= section.start && clamped <= section.end) ??
    PRO_KEYS_SECTIONS[PRO_KEYS_SECTIONS.length - 1]
  );
}

export function proKeysKeyColor(key: number): string {
  const section = proKeysSection(key);
  return isBlackKey(key) ? shadeHex(section.color, 0.62) : section.color;
}

export function pitchLabel(pitch: number): string {
  return `${KEY_NAMES[((pitch % 12) + 12) % 12]}${2 + Math.floor((pitch - 48) / 12)}`;
}

const PRO_KEYS_LANES: LaneDef[] = Array.from({ length: 25 }, (_, index) => ({
  type: index,
  name: pitchLabel(PRO_KEYS_MIN_PITCH + index),
  color: proKeysKeyColor(index),
}));

export const INSTRUMENTS: Record<InstrumentId, InstrumentDef> = {
  guitar: {
    id: "guitar",
    name: "Lead Guitar",
    short: "GTR",
    group: "guitar",
    section: "Single",
    iniKey: "diff_guitar",
    openType: 7,
    hasNotes: true,
    lanes: GUITAR_LANES,
  },
  bass: {
    id: "bass",
    name: "Bass",
    short: "BASS",
    group: "guitar",
    section: "DoubleBass",
    iniKey: "diff_bass",
    openType: 7,
    hasNotes: true,
    lanes: GUITAR_LANES,
  },
  rhythm: {
    id: "rhythm",
    name: "Rhythm Guitar",
    short: "RHY",
    group: "guitar",
    section: "DoubleRhythm",
    iniKey: "diff_rhythm",
    openType: 7,
    hasNotes: true,
    lanes: GUITAR_LANES,
  },
  keys: {
    id: "keys",
    name: "Keys",
    short: "KEYS",
    group: "guitar",
    section: "Keyboard",
    iniKey: "diff_keys",
    openType: 7,
    hasNotes: true,
    lanes: GUITAR_LANES,
  },
  proKeys: {
    id: "proKeys",
    name: "Pro Keys",
    short: "PROK",
    group: "guitar",
    section: "",
    iniKey: "diff_keys_real",
    hasNotes: true,
    lanes: PRO_KEYS_LANES,
  },
  ghlGuitar: {
    id: "ghlGuitar",
    name: "GHL Guitar",
    short: "GHL",
    group: "guitar",
    section: "GHLGuitar",
    iniKey: "diff_guitarghl",
    openType: 7,
    hasNotes: true,
    lanes: GHL_LANES,
  },
  ghlBass: {
    id: "ghlBass",
    name: "GHL Bass",
    short: "GHLB",
    group: "guitar",
    section: "GHLBass",
    iniKey: "diff_bassghl",
    openType: 7,
    hasNotes: true,
    lanes: GHL_LANES,
  },
  ghlRhythm: {
    id: "ghlRhythm",
    name: "GHL Rhythm",
    short: "GHLR",
    group: "guitar",
    section: "GHLRhythm",
    iniKey: "diff_rhythmghl",
    openType: 7,
    hasNotes: true,
    lanes: GHL_LANES,
  },
  drums: {
    id: "drums",
    name: "Drums",
    short: "DRM",
    group: "drums",
    section: "Drums",
    iniKey: "diff_drums",
    hasNotes: true,
    lanes: [
      { type: 0, name: "Kick", color: "#ff9330" },
      { type: 1, name: "Snare", color: "#ff4d5a" },
      { type: 2, name: "Hi-hat", color: "#ffd23f", cymbal: 66 },
      { type: 3, name: "Tom", color: "#3fa9ff", cymbal: 67 },
      { type: 4, name: "Crash", color: "#3ddc60", cymbal: 68 },
    ],
  },
  vocals: {
    id: "vocals",
    name: "Vocals",
    short: "VOX",
    group: "vocals",
    section: "",
    iniKey: "diff_vocals",
    hasNotes: false,
    lanes: [],
  },
  harm1: {
    id: "harm1",
    name: "Harmony 1",
    short: "HARM1",
    group: "vocals",
    section: "",
    iniKey: "",
    hasNotes: false,
    lanes: [],
  },
  harm2: {
    id: "harm2",
    name: "Harmony 2",
    short: "HARM2",
    group: "vocals",
    section: "",
    iniKey: "",
    hasNotes: false,
    lanes: [],
  },
  harm3: {
    id: "harm3",
    name: "Harmony 3",
    short: "HARM3",
    group: "vocals",
    section: "",
    iniKey: "",
    hasNotes: false,
    lanes: [],
  },
};

export const HARMONY_INSTRUMENTS: InstrumentId[] = ["harm1", "harm2", "harm3"];

export const INSTRUMENT_ORDER: InstrumentId[] = [
  "guitar",
  "bass",
  "rhythm",
  "keys",
  "proKeys",
  "ghlGuitar",
  "ghlBass",
  "ghlRhythm",
  "drums",
  "vocals",
  "harm1",
  "harm2",
  "harm3",
];

export const TARGET_INSTRUMENTS: InstrumentId[] = INSTRUMENT_ORDER.filter(
  (id) => !HARMONY_INSTRUMENTS.includes(id),
);

export function isHarmonyInstrument(instrument: InstrumentId): boolean {
  return HARMONY_INSTRUMENTS.includes(instrument);
}

export function isVocalPartInstrument(instrument: InstrumentId): boolean {
  return instrument === "vocals" || isHarmonyInstrument(instrument);
}

export const INSTRUMENT_GROUPS: { id: InstrumentGroup; label: string }[] = [
  { id: "guitar", label: "Guitar & Keys" },
  { id: "drums", label: "Drums" },
  { id: "vocals", label: "Vocals" },
];

export function instrumentsInGroup(group: InstrumentGroup): InstrumentId[] {
  return INSTRUMENT_ORDER.filter((id) => INSTRUMENTS[id].group === group);
}

export function difficultiesFor(instrument: InstrumentId): Difficulty[] {
  return INSTRUMENTS[instrument].hasNotes ? DIFFICULTIES : ["Expert"];
}

export function supportsReduction(instrument: InstrumentId): boolean {
  return ["guitar", "bass", "rhythm", "keys", "proKeys"].includes(instrument);
}

export interface Note {
  id: string;
  tick: number;
  type: number;
  length: number;
  force?: "hopo" | "tap";
  cymbal?: boolean;
  doubleKick?: boolean;
  dynamic?: "accent" | "ghost";
  slide?: boolean;
}

export type PhraseKind = "starpower" | "fill" | "roll1" | "roll2";

export const PHRASE_TYPES: Record<PhraseKind, number> = {
  starpower: 2,
  fill: 64,
  roll1: 65,
  roll2: 66,
};

export interface Phrase {
  id: string;
  tick: number;
  length: number;
  kind: PhraseKind;
  auto?: boolean;
}

export interface BpmPoint {
  tick: number;
  bpm: number;
}

export interface TimeSigPoint {
  tick: number;
  numerator: number;
  denominator: number;
}

export interface ChartEvent {
  id: string;
  tick: number;
  text: string;
}

export interface Track {
  instrument: InstrumentId;
  difficulty: Difficulty;
  notes: Note[];
  phrases: Phrase[];
  starPowerSkips?: { tick: number; length: number }[];
  events: ChartEvent[];
}

export interface SongMeta {
  name: string;
  artist: string;
  album: string;
  genre: string;
  year: string;
  charter: string;
  offset: number;
  previewStart: number;
  previewEnd: number;
}

export interface Chart {
  meta: SongMeta;
  resolution: number;
  bpms: BpmPoint[];
  timeSigs: TimeSigPoint[];
  events: ChartEvent[];
  tracks: Track[];
}

let idCounter = 0;
export function uid(prefix = "n"): string {
  idCounter += 1;
  return `${prefix}${idCounter.toString(36)}`;
}

export function emptyTrack(instrument: InstrumentId, difficulty: Difficulty): Track {
  return { instrument, difficulty, notes: [], phrases: [], events: [] };
}

export function difficultyRank(d: Difficulty): number {
  return DIFFICULTIES.indexOf(d);
}

export function trackKey(instrument: InstrumentId, difficulty: Difficulty): string {
  return `${instrument}:${difficulty}`;
}

export function findTrack(
  chart: Chart,
  instrument: InstrumentId,
  difficulty: Difficulty,
): Track | undefined {
  return chart.tracks.find((t) => t.instrument === instrument && t.difficulty === difficulty);
}

export function ensureTrack(
  chart: Chart,
  instrument: InstrumentId,
  difficulty: Difficulty,
): Track {
  let track = findTrack(chart, instrument, difficulty);
  if (!track) {
    track = emptyTrack(instrument, difficulty);
    chart.tracks.push(track);
  }
  return track;
}

export function sortNotes(notes: Note[]): Note[] {
  notes.sort((a, b) => a.tick - b.tick || a.type - b.type);
  return notes;
}

export function chartHasNotes(chart: Chart): boolean {
  return chart.tracks.some((t) => t.notes.length > 0);
}

export function cloneChart(chart: Chart): Chart {
  return structuredClone(chart);
}

export function createEmptyChart(): Chart {
  return {
    meta: {
      name: "Untitled",
      artist: "",
      album: "",
      genre: "",
      year: "",
      charter: "",
      offset: 0,
      previewStart: 0,
      previewEnd: 0,
    },
    resolution: 192,
    bpms: [{ tick: 0, bpm: 120 }],
    timeSigs: [{ tick: 0, numerator: 4, denominator: 4 }],
    events: [],
    tracks: INSTRUMENT_ORDER.flatMap((instrument) =>
      difficultiesFor(instrument).map((difficulty) => emptyTrack(instrument, difficulty)),
    ),
  };
}
