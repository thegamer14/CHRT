import { parseChart, writeChart } from "./chartIO";
import { parseMidi, tickToSeconds, type MidiFile } from "./midi";
import {
  autoChartMidi,
  autoChartTrackSet,
  buildVocalTrackEvents,
  phraseSpansFromEvents,
  splitSlideMarkup,
} from "./autochart";
import { buildChartSynthEvents } from "../audio/synth";
import {
  chartInstrumentsWithNotes,
  estimateChartOffset,
  noteOnsetTimes,
  offsetMatchIsClear,
} from "../audio/align";
import { simplifyNotes, simplifyNotesFor } from "./simplify";
import { Timing, snapTick } from "./timing";
import { sanitizeChart } from "../io/project";
import {
  INSTRUMENTS,
  VOCAL_MAX_PITCH,
  VOCAL_MIN_PITCH,
  createEmptyChart,
  ensureTrack,
  isBlackKey,
  pitchLabel,
  proKeysKeyColor,
  proKeysSection,
  uid,
  type Difficulty,
  type Note,
} from "./types";
import {
  LYRICS_H,
  PIANO_H,
  TOP_BAND_H,
  VOCAL_PIANO_TOP,
  timelineHeight,
  vocalPitchAtY,
  vocalPitchCenter,
  vocalPitchType,
} from "../components/timelineLayout";
import { addLyricLine, displayLyricLine, lyricLines, setLyricLineText, writeLyricLines } from "./lyrics";
import { parseSongIni, writeSongIni } from "./songIni";
import { parseTtml, ttmlToLyricLines } from "./ttml";
import { buildChartFromMidi, scanMidiForChart } from "./midiChart";
import { writeMidi } from "./midiWrite";
import {
  detectBeatTempoMap,
  detectTempo,
  detectTempoMap,
  wouldCollapseTempoMap,
} from "./tempoDetect";
import {
  starPowerCapacity,
  suggestStarPower,
  withStarPowerSuggestions,
} from "./starPower";
import { findPlacementTick, laneOccupied } from "./placement";
import { instrumentForName, readScoreFile } from "./scoreImport";

let failures = 0;
function check(label: string, condition: boolean, detail?: unknown) {
  if (condition) {
    console.log(`  ok   ${label}`);
  } else {
    failures += 1;
    console.error(`  FAIL ${label}${detail !== undefined ? ` — ${JSON.stringify(detail)}` : ""}`);
  }
}
function near(label: string, actual: number, expected: number, epsilon = 1e-6) {
  check(`${label} (${actual.toFixed(4)} ≈ ${expected.toFixed(4)})`, Math.abs(actual - expected) < epsilon, {
    actual,
    expected,
  });
}

console.log("\n[.chart parsing]");
const sample = `[Song]
{
Name = "Test Song"
Artist = "CHRT"
Album = "Unit"
Genre = "Rock"
Year = "2026"
Charter = "self test"
Resolution = 192
Offset = 0.250
PreviewStart = 12.5
PreviewEnd = 42
}
[SyncTrack]
{
0 = TS 4
0 = B 120000
768 = B 150500
}
[Events]
{
384 = E "section Verse"
1152 = E "end"
}
[ExpertSingle]
{
576 = N 2 192
384 = N 1 0
384 = N 0 0
384 = N 5 0
480 = N 7 192
576 = N 4 0
}
[ExpertDrums]
{
384 = N 1 0
192 = N 0 0
192 = N 66 48
384 = N 68 0
}
`;

const parsed = parseChart(sample);
const chart = parsed.chart;
check("song name", chart.meta.name === "Test Song", chart.meta.name);
check("charter", chart.meta.charter === "self test");
check("resolution", chart.resolution === 192);
check("offset seconds", Math.abs(chart.meta.offset - 0.25) < 1e-9);
check("no warnings", parsed.warnings.length === 0, parsed.warnings);
check("two bpm points", chart.bpms.length === 2, chart.bpms);
check("second bpm 150.5", Math.abs(chart.bpms[1].bpm - 150.5) < 1e-9, chart.bpms[1]);
check("time sig parsed", chart.timeSigs[0].numerator === 4 && chart.timeSigs[0].denominator === 4);
check("global event", chart.events[0].text === "section Verse", chart.events[0]);

const guitar = chart.tracks.find((t) => t.instrument === "guitar" && t.difficulty === "Expert");
check("guitar track exists", Boolean(guitar));
const guitarNotes = guitar?.notes ?? [];
check("guitar note count", guitarNotes.length === 5, guitarNotes.length);
check("notes sorted", guitarNotes.every((note, index) => index === 0 || guitarNotes[index - 1].tick <= note.tick));
const hopoTick = guitarNotes.filter((note) => note.tick === 384);
check("modifier line is not a note", hopoTick.length === 2, hopoTick.map((n) => n.type));
check("hopo flag applied", hopoTick.every((note) => note.force === "hopo"));
const openNote = guitarNotes.find((note) => note.type === 7);
check("open note sustain", openNote?.length === 192, openNote);

const drums = chart.tracks.find((t) => t.instrument === "drums" && t.difficulty === "Expert");
const drumNotes = drums?.notes ?? [];
check("cymbal parsed", drumNotes.some((note) => note.type === 2 && note.cymbal === true), drumNotes);
check("cymbal sustain", drumNotes.find((note) => note.cymbal)?.length === 48);
check("kick parsed", drumNotes.some((note) => note.type === 0));
check("crash cymbal parsed", drumNotes.some((note) => note.type === 4 && note.cymbal));

console.log("\n[.chart writing]");
const text = writeChart(chart, { musicFile: "song.ogg" });
check("has song section", text.includes("[Song]"));
check("has resolution", text.includes("Resolution = 192"));
check("has bpm integer", text.includes("0 = B 120000"), text.split("\n").filter((l) => l.includes("B ")));
check("has changed bpm", text.includes("768 = B 150500"));
check("has star section event", text.includes('384 = E "section Verse"'));
check("has open note", text.includes("480 = N 7 192"));
check("has hopo modifier", text.includes("384 = N 5 0"));
check("has cymbal note", text.includes("192 = N 66 48"));
check("trailing newline", text.endsWith("\n"));

const reprinted = parseChart(text).chart;
check("round trip note count", reprinted.tracks.reduce((sum, t) => sum + t.notes.length, 0) === chart.tracks.reduce((sum, t) => sum + t.notes.length, 0));
check("round trip bpm count", reprinted.bpms.length === chart.bpms.length);
check("round trip offset", Math.abs(reprinted.meta.offset - chart.meta.offset) < 1e-6);

function tickOrderOk(fileText: string): boolean {
  let inSection = false;
  let last = -1;
  for (const raw of fileText.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("[") && line.endsWith("]")) {
      inSection = line !== "[Song]";
      last = -1;
      continue;
    }
    if (line === "{" || line === "}") continue;
    if (!inSection) continue;
    const match = /^(\d+)\s*=/.exec(line);
    if (!match) continue;
    const tick = Number(match[1]);
    if (tick < last) return false;
    last = tick;
  }
  return true;
}
check("ticks never decrease", tickOrderOk(text));

console.log("\n[timing]");
const timing = new Timing(192, [{ tick: 0, bpm: 120 }, { tick: 768, bpm: 150.5 }], [{ tick: 0, numerator: 4, denominator: 4 }]);
near("192 ticks at 120bpm = 0.5s", timing.secondsAtTick(192), 0.5);
near("768 ticks at 120bpm = 2s", timing.secondsAtTick(768), 2);
near("one beat after bpm change", timing.secondsAtTick(960), 2 + 60 / 150.5);
near("inverse lookup", timing.tickAtSeconds(2), 768);
near("inverse at 1.25s", timing.tickAtSeconds(1.25), 480);
check("snap to 1/16", snapTick(50, 192, 16) === 48);
check("snap to 1/8 triplet", snapTick(70, 192, 12) === 64);
check("measure length 4/4", timing.ticksPerMeasure(0) === 768);
const measures = timing.measures(0, 2400);
check("measure numbers", measures[0]?.number === 1 && measures[1]?.number === 2, measures.slice(0, 3));
check("position label", timing.positionLabel(768 + 192) === "2.2", timing.positionLabel(768 + 192));

console.log("\n[difficulty reduction]");
const sixteenths = [];
for (let i = 0; i < 16; i++) {
  sixteenths.push({ id: uid(), tick: i * 48, type: i % 5, length: 0 });
}
sixteenths.push({ id: uid(), tick: 0, type: 4, length: 0 });
const context = { resolution: 192, bpmAtTick: () => 120 };
const easy = simplifyNotes(sixteenths, "Easy", context);
check("easy thins to quarter notes", easy.length === 4, easy.length);
check("easy caps lanes to G/R/Y", easy.every((note) => note.type <= 2), easy.map((n) => n.type));
check("easy removes chords", new Set(easy.map((n) => n.tick)).size === easy.length);
const hard = simplifyNotes(sixteenths, "Hard", context);
check("hard keeps 16ths", hard.length >= 6, hard.length);
const openEasy = simplifyNotes([{ id: uid(), tick: 0, type: 7, length: 0 }], "Easy", context);
check(
  "open notes survive difficulty reduction",
  openEasy.length === 1 && openEasy[0].type === 7,
  openEasy,
);
check("hard caps chords at 2", (() => {
  const byTick = new Map<number, number>();
  for (const note of hard) byTick.set(note.tick, (byTick.get(note.tick) ?? 0) + 1);
  return [...byTick.values()].every((count) => count <= 2);
})());

console.log("\n[MIDI parsing]");
const midiBytes = buildTestMidi();
const midi = parseMidi(midiBytes);
check("one track", midi.tracks.length === 1, midi.tracks.length);
check("ppq", midi.ppq === 480, midi.ppq);
check("two notes", midi.tracks[0].notes.length === 2, midi.tracks[0].notes.length);
check("note pitches", midi.tracks[0].notes.map((n) => n.pitch).join(",") === "60,64");
check("tempo", midi.tempos[0].usPerQuarter === 500000);
check("time signature", midi.timeSigs[0].numerator === 4 && midi.timeSigs[0].denominator === 4);
near("midi tick to seconds", tickToSeconds(midi.tempos, midi.ppq, 480), 0.5);

const auto = autoChartMidi(midi, {
  resolution: 192,
  trackIndex: null,
  target: "Expert",
  maxSimultaneous: 3,
  maxNotesPerSecond: 14,
  minNoteGapBeats: 0.25,
  sustainGapBeats: 0.125,
  sustainMinBeats: 0.4,
  quantizeDenominator: 16,
  useMidiTempo: true,
});
check("auto-chart produced notes", auto.notes.length === 2, auto.notes);
check("auto-chart lanes in range", auto.notes.every((note) => note.type >= 0 && note.type <= 4));
check("auto-chart chart tempo", auto.bpms[0].bpm === 120, auto.bpms[0]);
check("auto-chart quantized", auto.notes.every((note) => note.tick % 48 === 0), auto.notes.map((n) => n.tick));
check("auto-chart sustain", auto.notes.some((note) => note.length > 0), auto.notes.map((n) => n.length));
check("MIDI sources use pitch lanes", auto.stats.mapping === "pitch", auto.stats);

console.log("\n[tab-aware auto-chart]");
const tabMidi: MidiFile = {
  ppq: 480,
  tempos: [{ tick: 0, usPerQuarter: 500000 }],
  timeSigs: [{ tick: 0, numerator: 4, denominator: 4 }],
  tracks: [
    {
      index: 0,
      name: "Lead Guitar",
      programs: new Set(),
      texts: [],
      notes: [
        { startTick: 0, endTick: 240, pitch: 40, velocity: 100, channel: 0, tab: { string: 1, fret: 0, openPitch: 40 } },
        { startTick: 480, endTick: 720, pitch: 43, velocity: 100, channel: 0, tab: { string: 1, fret: 3, openPitch: 40 } },
        { startTick: 960, endTick: 1200, pitch: 50, velocity: 100, channel: 0, tab: { string: 3, fret: 2, openPitch: 50 } },
        { startTick: 960, endTick: 1200, pitch: 55, velocity: 100, channel: 0, tab: { string: 4, fret: 2, openPitch: 55 } },
      ],
    },
  ],
};
const tabOptions = {
  resolution: 192,
  trackIndex: null,
  target: "Expert" as const,
  maxSimultaneous: 3,
  maxNotesPerSecond: 14,
  minNoteGapBeats: 0.25,
  sustainGapBeats: 0.125,
  sustainMinBeats: 0.4,
  quantizeDenominator: 16,
  useMidiTempo: true,
};
const tabChart = autoChartMidi(tabMidi, { ...tabOptions, laneMapping: "tab" });
check("tab mapping used", tabChart.stats.mapping === "tab", tabChart.stats);
check(
  "open low string becomes an open note",
  tabChart.notes.some((note) => note.tick === 0 && note.type === 7),
  tabChart.notes,
);
const tabChord = tabChart.notes.filter((note) => note.tick === 384);
check(
  "tab chord keeps its voices on distinct lanes",
  new Set(tabChord.map((note) => note.type)).size === 2,
  tabChord,
);
check(
  "tab lanes stay in range",
  tabChart.notes.every((note) => (note.type >= 0 && note.type <= 4) || note.type === 7),
  tabChart.notes.map((note) => note.type),
);
const autoTabbed = autoChartMidi(tabMidi, tabOptions);
check("tab mapping auto-detected", autoTabbed.stats.mapping === "tab", autoTabbed.stats);
const forcedPitch = autoChartMidi(tabMidi, { ...tabOptions, laneMapping: "pitch" });
check("pitch mapping can be forced", forcedPitch.stats.mapping === "pitch", forcedPitch.stats);

const trackSet = autoChartTrackSet(midi, [{ trackIndex: 0, instrument: "guitar" }], {
  resolution: 192,
  target: "Expert",
});
check("track set charts the requested track", trackSet.tracks.length === 1, trackSet.tracks);
check("track set carries tempo", trackSet.bpms[0]?.bpm === 120, trackSet.bpms[0]);
check("track set keeps the instrument", trackSet.tracks[0]?.instrument === "guitar");
const missingTrack = autoChartTrackSet(midi, [{ trackIndex: 99, instrument: "bass" }], {
  resolution: 192,
});
check("track set falls back when a track is missing", missingTrack.tracks.length === 1, missingTrack);

console.log("\n[all-instrument auto-chart]");
check(
  "GHL track names map to GHL instruments",
  instrumentForName("GHL Guitar") === "ghlGuitar" &&
    instrumentForName("GHL Bass") === "ghlBass" &&
    instrumentForName("GHL Rhythm") === "ghlRhythm",
);
check("drum track names map to drums", instrumentForName("Drums") === "drums");

const ghlChart = autoChartMidi(tabMidi, { ...tabOptions, instrument: "ghlGuitar" });
const GHL_TYPES = [0, 1, 2, 3, 4, 8];
check("GHL target is recorded", ghlChart.stats.instrument === "ghlGuitar", ghlChart.stats);
check(
  "GHL lanes use the six-fret set",
  ghlChart.notes.every((note) => note.type === 7 || GHL_TYPES.includes(note.type)),
  ghlChart.notes.map((note) => note.type),
);
check(
  "GHL chart reaches the black-3 lane",
  ghlChart.notes.some((note) => note.type === 8),
  ghlChart.notes.map((note) => note.type),
);
check(
  "GHL keeps the open low string",
  ghlChart.notes.some((note) => note.tick === 0 && note.type === 7),
  ghlChart.notes,
);
const ghlChord = ghlChart.notes.filter((note) => note.tick === 384);
check(
  "GHL chords use distinct lanes",
  new Set(ghlChord.map((note) => note.type)).size === 2,
  ghlChord,
);

const ghlSource: Note[] = [
  { id: uid(), tick: 0, type: 8, length: 0 },
  { id: uid(), tick: 0, type: 0, length: 0 },
  { id: uid(), tick: 384, type: 8, length: 0 },
];
const ghlHard = simplifyNotesFor("ghlGuitar", ghlSource, "Hard", context);
check(
  "GHL reduction keeps six-lane types valid",
  ghlHard.length > 0 && ghlHard.every((note) => [0, 1, 2, 3, 4, 7, 8].includes(note.type)),
  ghlHard,
);
check(
  "GHL Easy caps lanes to the low three",
  simplifyNotesFor("ghlGuitar", ghlSource, "Easy", context).every((note) => note.type <= 2),
  simplifyNotesFor("ghlGuitar", ghlSource, "Easy", context),
);

const drumSourceMidi: MidiFile = {
  ppq: 480,
  tempos: [{ tick: 0, usPerQuarter: 500000 }],
  timeSigs: [{ tick: 0, numerator: 4, denominator: 4 }],
  tracks: [
    {
      index: 0,
      name: "Drums",
      programs: new Set(),
      texts: [],
      notes: [
        { startTick: 0, endTick: 120, pitch: 36, velocity: 100, channel: 9 },
        { startTick: 240, endTick: 360, pitch: 38, velocity: 100, channel: 9 },
        { startTick: 480, endTick: 600, pitch: 42, velocity: 100, channel: 9 },
        { startTick: 720, endTick: 840, pitch: 45, velocity: 100, channel: 9 },
        { startTick: 960, endTick: 1080, pitch: 49, velocity: 100, channel: 9 },
        { startTick: 1200, endTick: 1320, pitch: 51, velocity: 100, channel: 9 },
      ],
    },
  ],
};
const drumChart = autoChartMidi(drumSourceMidi, { ...tabOptions, trackIndex: 0, instrument: "drums" });
check("drum source charts to lanes", drumChart.stats.instrument === "drums");
check(
  "GM drum pitches map to kick, snare, hi-hat, tom, crash, ride",
  drumChart.notes.map((note) => note.type).join(",") === "0,1,2,3,4,3",
  drumChart.notes,
);
check("drum notes carry cymbal flags", drumChart.notes.filter((note) => note.type === 2)[0]?.cymbal === true && drumChart.notes.filter((note) => note.type === 4)[0]?.cymbal === true);
check("tom is not a cymbal", drumChart.notes.filter((note) => note.type === 3)[0]?.cymbal === false);
check("ride is a cymbal", drumChart.notes.filter((note) => note.type === 3)[1]?.cymbal === true);
check("drum notes have no sustains", drumChart.notes.every((note) => note.length === 0));

const melodyDrums = autoChartMidi(midi, { ...tabOptions, instrument: "drums" });
check(
  "melodic track converts to drums",
  melodyDrums.notes.length === 2 && melodyDrums.notes.every((note) => note.type >= 0 && note.type <= 4 && note.length === 0),
  melodyDrums.notes,
);
check(
  "melodic drums mark cymbal lanes",
  melodyDrums.notes.every((note) => note.type < 2 || typeof note.cymbal === "boolean"),
  melodyDrums.notes,
);

const drumLaneNotes: Note[] = [
  { id: uid(), tick: 0, type: 0, length: 0 },
  { id: uid(), tick: 0, type: 1, length: 0 },
  { id: uid(), tick: 48, type: 4, length: 0, cymbal: true },
  { id: uid(), tick: 96, type: 2, length: 0, cymbal: true },
];
const drumHard = simplifyNotesFor("drums", drumLaneNotes, "Hard", context);
check(
  "drum reduction keeps lanes and cymbals",
  drumHard.some((note) => note.type === 4 && note.cymbal === true) &&
    drumHard.every((note) => note.type >= 0 && note.type <= 4),
  drumHard,
);
const drumEasy = simplifyNotesFor("drums", drumLaneNotes, "Easy", context);
check("drum reduction thins easy notes", drumEasy.length <= 1, drumEasy);

const vocalTrackMidi: MidiFile = {
  ppq: 480,
  tempos: [{ tick: 0, usPerQuarter: 500000 }],
  timeSigs: [{ tick: 0, numerator: 4, denominator: 4 }],
  tracks: [
    {
      index: 0,
      name: "Vocals",
      programs: new Set(),
      texts: [
        { tick: 0, text: "Hel-", kind: "lyric" },
        { tick: 240, text: "lo", kind: "lyric" },
        { tick: 1440, text: "world", kind: "lyric" },
      ],
      notes: [
        { startTick: 0, endTick: 1920, pitch: 105, velocity: 100, channel: 0 },
        { startTick: 0, endTick: 240, pitch: 60, velocity: 100, channel: 0 },
        { startTick: 240, endTick: 480, pitch: 60, velocity: 100, channel: 0 },
        { startTick: 1440, endTick: 1680, pitch: 60, velocity: 100, channel: 0 },
      ],
    },
  ],
};
const vocalChart = autoChartMidi(vocalTrackMidi, { ...tabOptions, trackIndex: 0, instrument: "vocals" });
check(
  "vocals produce lyric events",
  vocalChart.events.filter((event) => event.text.startsWith("lyric ")).length === 3,
  vocalChart.events,
);
check(
  "vocals use the phrase markers",
  vocalChart.events.filter((event) => event.text === "phrase_start").length === 1 &&
    vocalChart.events.filter((event) => event.text === "phrase_end").length === 1,
  vocalChart.events,
);
check(
  "vocals keep pitch notes and lyric events",
  vocalChart.notes.length === 3 &&
    vocalChart.notes[0].type === 60 - 36 &&
    vocalChart.notes[0].tick === 0 &&
    vocalChart.stats.chartedNotes === 3 &&
    vocalChart.stats.lyricEvents === 3,
  vocalChart,
);
const vocalNoLyrics = autoChartMidi(tabMidi, { ...tabOptions, instrument: "vocals" });
check(
  "lyric-less track still charts vocal pitches with phrases",
  vocalNoLyrics.notes.length > 0 &&
    vocalNoLyrics.events.some((event) => event.text === "phrase_start") &&
    vocalNoLyrics.events.some((event) => event.text === "phrase_end"),
  vocalNoLyrics,
);
const noLyrics = autoChartTrackSet(drumSourceMidi, [{ trackIndex: 0, instrument: "vocals" }], {
  resolution: 192,
});
check("vocals without lyrics lands in skipped", noLyrics.tracks.length === 0 && noLyrics.skipped.length === 1, noLyrics);

const ghlSet = autoChartTrackSet(tabMidi, [{ trackIndex: 0, instrument: "ghlGuitar" }], {
  resolution: 192,
});
check(
  "track set supports GHL",
  ghlSet.tracks[0]?.instrument === "ghlGuitar" && ghlSet.tracks[0].notes.length > 0,
  ghlSet,
);
const drumSet = autoChartTrackSet(drumSourceMidi, [{ trackIndex: 0, instrument: "drums" }], {
  resolution: 192,
});
check(
  "track set supports drums",
  drumSet.tracks[0]?.instrument === "drums" && drumSet.tracks[0].notes.length === 6,
  drumSet,
);
const mixedSet = autoChartTrackSet(
  vocalTrackMidi,
  [
    { trackIndex: 0, instrument: "guitar" },
    { trackIndex: 0, instrument: "vocals" },
  ],
  { resolution: 192 },
);
check(
  "track set carries vocal events and notes together",
  mixedSet.tracks.some((entry) => entry.instrument === "vocals" && entry.events.length > 0 && entry.notes.length === 3) &&
    mixedSet.tracks.some((entry) => entry.instrument === "guitar" && entry.notes.length > 0),
  mixedSet,
);

const guitarWithLyrics = autoChartMidi(vocalTrackMidi, {
  ...tabOptions,
  trackIndex: 0,
  instrument: "guitar",
});
check(
  "auto-chart adds the selected track's lyrics to other instruments",
  guitarWithLyrics.events.filter((event) => event.text.startsWith("lyric ")).length === 3 &&
    guitarWithLyrics.stats.lyricEvents === 3 &&
    guitarWithLyrics.notes.length > 0,
  guitarWithLyrics.events,
);
const lyricBackedMidi: MidiFile = {
  ppq: 480,
  tempos: [{ tick: 0, usPerQuarter: 500000 }],
  timeSigs: [{ tick: 0, numerator: 4, denominator: 4 }],
  tracks: [
    {
      index: 0,
      name: "Lead Guitar",
      programs: new Set(),
      texts: [],
      notes: tabMidi.tracks[0].notes,
    },
    {
      index: 1,
      name: "PART VOCALS",
      programs: new Set(),
      texts: [
        { tick: 0, text: "Sing", kind: "lyric" },
        { tick: 480, text: "along", kind: "lyric" },
      ],
      notes: [],
    },
  ],
};
const lyricBackedSet = autoChartTrackSet(
  lyricBackedMidi,
  [{ trackIndex: 0, instrument: "guitar" }],
  { resolution: 192 },
);
check(
  "auto-chart finds lyrics on another track in the file",
  lyricBackedSet.lyrics?.filter((event) => event.text.startsWith("lyric ")).length === 2 &&
    lyricBackedSet.tracks[0]?.instrument === "guitar" &&
    lyricBackedSet.tracks[0].events.length === 0,
  lyricBackedSet.lyrics,
);
const textLyricMidi: MidiFile = {
  ppq: 480,
  tempos: [{ tick: 0, usPerQuarter: 500000 }],
  timeSigs: [{ tick: 0, numerator: 4, denominator: 4 }],
  tracks: [
    {
      index: 0,
      name: "Lead Guitar",
      programs: new Set(),
      texts: [],
      notes: tabMidi.tracks[0].notes,
    },
    {
      index: 1,
      name: "PART VOCALS",
      programs: new Set(),
      texts: [
        { tick: 0, text: "[play]", kind: "text" },
        { tick: 0, text: "Hey", kind: "text" },
        { tick: 480, text: "there", kind: "text" },
      ],
      notes: [],
    },
  ],
};
const textLyricGuitar = autoChartMidi(textLyricMidi, {
  ...tabOptions,
  trackIndex: 0,
  instrument: "guitar",
});
check(
  "auto-chart reads text-event lyrics on vocal tracks",
  textLyricGuitar.events.filter((event) => event.text.startsWith("lyric ")).length === 2,
  textLyricGuitar.events,
);

const hasOverlappingNotes = (notes: Note[]): boolean => {
  const ordered = [...notes].sort((a, b) => a.tick - b.tick || a.type - b.type);
  return ordered.some((note, index) => {
    if (index === 0) return false;
    const previous = ordered[index - 1];
    return note.tick === previous.tick || note.tick < previous.tick + Math.max(0, previous.length);
  });
};
const overlapVocalMidi: MidiFile = {
  ppq: 480,
  tempos: [{ tick: 0, usPerQuarter: 500000 }],
  timeSigs: [{ tick: 0, numerator: 4, denominator: 4 }],
  tracks: [
    {
      index: 0,
      name: "Lead Vocals",
      programs: new Set(),
      texts: [
        { tick: 0, text: "held", kind: "lyric" },
        { tick: 480, text: "chord", kind: "lyric" },
      ],
      notes: [
        { startTick: 0, endTick: 480, pitch: 60, velocity: 100, channel: 0 },
        { startTick: 240, endTick: 480, pitch: 64, velocity: 100, channel: 0 },
        { startTick: 480, endTick: 720, pitch: 62, velocity: 100, channel: 0 },
        { startTick: 480, endTick: 720, pitch: 67, velocity: 100, channel: 0 },
      ],
    },
  ],
};
const overlapVocal = autoChartMidi(overlapVocalMidi, {
  ...tabOptions,
  trackIndex: 0,
  instrument: "vocals",
});
check(
  "auto-chart vocals move overlapping notes to Harmony 2",
  overlapVocal.notes.length === 2 &&
    overlapVocal.notes.every((note) => note.tick === 0 || note.tick === 192) &&
    overlapVocal.notes[1].type === 67 - 36 &&
    overlapVocal.harmonyNotes?.length === 2 &&
    overlapVocal.harmonyNotes.some((note) => note.type === 64 - 36 && note.tick === 96) &&
    overlapVocal.harmonyNotes.some((note) => note.type === 62 - 36 && note.tick === 192) &&
    overlapVocal.stats.movedToHarmony === 2 &&
    !hasOverlappingNotes(overlapVocal.notes),
  { notes: overlapVocal.notes, harmony: overlapVocal.harmonyNotes },
);
const overlapSet = autoChartTrackSet(
  overlapVocalMidi,
  [{ trackIndex: 0, instrument: "vocals" }],
  { resolution: 192 },
);
const overlapLead = overlapSet.tracks.find((entry) => entry.instrument === "vocals");
const overlapHarm1 = overlapSet.tracks.find((entry) => entry.instrument === "harm1");
const overlapHarm2 = overlapSet.tracks.find((entry) => entry.instrument === "harm2");
check(
  "overlapping lead vocals become HARM1 and HARM2",
  Boolean(
    overlapLead &&
      overlapHarm1 &&
      overlapHarm2 &&
      overlapSet.tracks.map((entry) => entry.instrument).join(",") === "vocals,harm1,harm2" &&
      overlapLead.notes.length === 2 &&
      overlapHarm1.notes.length === 2 &&
      overlapHarm2.notes.length === 2 &&
      !hasOverlappingNotes(overlapLead.notes) &&
      !hasOverlappingNotes(overlapHarm2.notes),
  ),
  overlapSet.tracks.map((entry) => ({ instrument: entry.instrument, notes: entry.notes })),
);

const slideVocalMidi: MidiFile = {
  ppq: 480,
  tempos: [{ tick: 0, usPerQuarter: 500000 }],
  timeSigs: [{ tick: 0, numerator: 4, denominator: 4 }],
  tracks: [
    {
      index: 0,
      name: "PART VOCALS",
      programs: new Set(),
      texts: [
        { tick: 0, text: "hope", kind: "lyric" },
        { tick: 240, text: "+", kind: "lyric" },
        { tick: 480, text: "less#", kind: "lyric" },
      ],
      notes: [
        { startTick: 0, endTick: 240, pitch: 60, velocity: 100, channel: 0 },
        { startTick: 240, endTick: 480, pitch: 67, velocity: 100, channel: 0 },
        { startTick: 480, endTick: 720, pitch: 65, velocity: 100, channel: 0 },
      ],
    },
  ],
};
const slideChart = autoChartMidi(slideVocalMidi, {
  ...tabOptions,
  trackIndex: 0,
  instrument: "vocals",
});
check(
  "vocal slide notes are marked and not shown as lyric words",
  slideChart.notes.length === 3 &&
    slideChart.notes[0].slide !== true &&
    slideChart.notes[1].slide === true &&
    slideChart.notes[2].slide !== true &&
    slideChart.events.filter((event) => event.text.startsWith("lyric ")).length === 2 &&
    !slideChart.events.some((event) => event.text.trim() === "lyric +") &&
    slideChart.events.some((event) => event.text === "lyric less#"),
  { notes: slideChart.notes, events: slideChart.events },
);
const slideDisplayWords = [
  { id: "a", tick: 0, text: "hope" },
  { id: "b", tick: 96, text: "+" },
  { id: "c", tick: 192, text: "less#" },
];
const slideDisplay = displayLyricLine({
  startTick: 0,
  endTick: 288,
  startId: null,
  endId: null,
  words: slideDisplayWords,
});
check("displayed lyrics drop Rock Band markup", slideDisplay === "hope less", slideDisplay);
const slideOutChart = createEmptyChart();
slideOutChart.resolution = 192;
ensureTrack(slideOutChart, "vocals", "Expert").notes = slideChart.notes.map((note) => ({
  ...note,
  id: uid(),
}));
slideOutChart.events = slideChart.events.map((event) => ({ ...event, id: uid("e") }));
const slideMidiOut = parseMidi(writeMidi(slideOutChart));
const slideVocOut = slideMidiOut.tracks.find((track) => track.name === "PART VOCALS")!;
const slideLyricsOut = slideVocOut.texts.filter((event) => event.kind === "lyric");
check(
  "MIDI export writes the + lyric for slide notes",
  slideLyricsOut.filter((event) => event.text === "+").length === 1 &&
    slideLyricsOut.find((event) => event.text === "+")?.tick === 96 &&
    slideLyricsOut.some((event) => event.text === "hope" && event.tick === 0) &&
    slideVocOut.notes.some((note) => note.pitch === 67 && note.startTick === 96),
  { lyrics: slideLyricsOut, notes: slideVocOut.notes },
);
const slideChartText = writeChart(slideOutChart);
check("chart export writes the + lyric for slide notes", slideChartText.includes("lyric +"), slideChartText);
const slideScan = scanMidiForChart(slideMidiOut);
const slideImport = buildChartFromMidi(slideMidiOut, {
  trackIndexes: slideScan.tracks
    .filter((entry) => entry.importable && entry.total > 0)
    .map((entry) => entry.trackIndex),
});
const slideImportedVocals = slideImport.chart.tracks.find(
  (track) => track.instrument === "vocals" && track.difficulty === "Expert",
);
check(
  "chart import keeps slide flags",
  slideImportedVocals?.notes.filter((note) => note.slide).length === 1 &&
    slideImport.lyrics === 2,
  { notes: slideImportedVocals?.notes, lyrics: slideImport.lyrics },
);

console.log("\n[guide track]");
const guideChart = createEmptyChart();
ensureTrack(guideChart, "guitar", "Expert").notes.push({ id: uid(), tick: 0, type: 0, length: 192 });
ensureTrack(guideChart, "guitar", "Expert").notes.push({ id: uid(), tick: 192, type: 3, length: 0 });
ensureTrack(guideChart, "drums", "Expert").notes.push({ id: uid(), tick: 96, type: 0, length: 0 });
const guideEvents = buildChartSynthEvents(guideChart, Timing.fromChart(guideChart));
check("guide builds one event per note", guideEvents.length === 3, guideEvents.length);
check(
  "guide events sorted",
  guideEvents.every((event, index) => index === 0 || event.time >= guideEvents[index - 1].time),
);
check("guide marks drums", guideEvents.filter((event) => event.voice === "drums").length === 1);
check("guide keeps sustain length", guideEvents[0].length > 0.4, guideEvents[0].length);
const offsetChart = createEmptyChart();
offsetChart.meta.offset = 0.25;
ensureTrack(offsetChart, "guitar", "Expert").notes.push({ id: uid(), tick: 0, type: 0, length: 0 });
const offsetEvent = buildChartSynthEvents(offsetChart, Timing.fromChart(offsetChart))[0];
check("guide applies the chart offset", Math.abs(offsetEvent.time - 0.25) < 1e-9, offsetEvent.time);
const richGuideChart = createEmptyChart();
ensureTrack(richGuideChart, "proKeys", "Expert").notes.push({ id: uid(), tick: 0, type: 12, length: 192 });
ensureTrack(richGuideChart, "proKeys", "Easy").notes.push({ id: uid(), tick: 0, type: 0, length: 192 });
ensureTrack(richGuideChart, "vocals", "Expert").notes.push({ id: uid(), tick: 0, type: 24, length: 192 });
ensureTrack(richGuideChart, "vocals", "Expert").notes.push({ id: uid(), tick: 192, type: 60, length: 0 });
ensureTrack(richGuideChart, "harm2", "Expert").notes.push({ id: uid(), tick: 192, type: 27, length: 0 });
const richGuide = buildChartSynthEvents(richGuideChart, Timing.fromChart(richGuideChart));
check(
  "guide plays Pro Keys as a piano voice",
  richGuide.filter((event) => event.voice === "piano").length === 1 &&
    richGuide.some((event) => event.voice === "piano" && event.lane === 12),
  richGuide,
);
check(
  "guide plays vocals and harmonies as a vocal voice",
  richGuide.filter((event) => event.voice === "vocal").length === 2 &&
    richGuide.some((event) => event.voice === "vocal" && event.lane === 24) &&
    richGuide.some((event) => event.voice === "vocal" && event.lane === 27),
  richGuide,
);
check(
  "guide plays one difficulty per instrument",
  richGuide.length === 3 &&
    !richGuide.some((event) => event.voice === "piano" && event.lane === 0),
  richGuide,
);
const bandGuideChart = createEmptyChart();
ensureTrack(bandGuideChart, "bass", "Expert").notes.push({ id: uid(), tick: 0, type: 2, length: 96 });
ensureTrack(bandGuideChart, "keys", "Expert").notes.push({ id: uid(), tick: 0, type: 1, length: 96 });
ensureTrack(bandGuideChart, "rhythm", "Expert").notes.push({ id: uid(), tick: 0, type: 0, length: 0 });
ensureTrack(bandGuideChart, "ghlBass", "Expert").notes.push({ id: uid(), tick: 96, type: 0, length: 0 });
ensureTrack(bandGuideChart, "drums", "Expert").notes.push({ id: uid(), tick: 0, type: 1, length: 0 });
ensureTrack(bandGuideChart, "drums", "Expert").notes.push({ id: uid(), tick: 48, type: 3, length: 0, cymbal: false });
ensureTrack(bandGuideChart, "drums", "Expert").notes.push({ id: uid(), tick: 96, type: 4, length: 0 });
const bandGuide = buildChartSynthEvents(bandGuideChart, Timing.fromChart(bandGuideChart));
check(
  "guide uses separate voices for guitar, bass, keys and drums",
  bandGuide.filter((event) => event.voice === "guitar").length === 1 &&
    bandGuide.filter((event) => event.voice === "bass").length === 2 &&
    bandGuide.filter((event) => event.voice === "keys").length === 1 &&
    bandGuide.filter((event) => event.voice === "drums").length === 3,
  bandGuide,
);
check(
  "guide keeps drum cymbal flags",
  bandGuide.some((event) => event.voice === "drums" && event.lane === 3 && event.cymbal === false) &&
    bandGuide.some((event) => event.voice === "drums" && event.lane === 4 && event.cymbal === undefined),
  bandGuide.filter((event) => event.voice === "drums"),
);

console.log("\n[project sanitising]");
const broken = sanitizeChart({ meta: { name: "X" }, tracks: [{ instrument: "guitar", difficulty: "Expert", notes: [{ tick: 10, type: 1 }] }] });
check("sanitise fills meta", broken.meta.artist === "");
check("sanitise normalises bpm", broken.bpms.length === 1 && broken.bpms[0].tick === 0);
check("sanitise keeps note", broken.tracks[0].notes.length === 1);
const empty = createEmptyChart();
check("empty chart has all tracks", empty.tracks.length === 40, empty.tracks.length);
const sanitizedSlide = sanitizeChart({
  meta: { name: "Slide" },
  tracks: [
    {
      instrument: "vocals",
      difficulty: "Expert",
      notes: [{ tick: 0, type: 24, length: 96, slide: true }],
      events: [],
    },
  ],
});
check(
  "sanitise keeps slide notes",
  sanitizedSlide.tracks.find((track) => track.instrument === "vocals")?.notes[0]?.slide === true,
  sanitizedSlide.tracks.find((track) => track.instrument === "vocals")?.notes,
);
const target = ensureTrack(empty, "drums", "Hard");
target.notes.push({ id: uid(), tick: 0, type: 1, length: 0 });
check("ensureTrack reuses existing track", empty.tracks.length === 40);

console.log("\n[full instrument set]");
const richChart = parseChart(`[Song]
{
Name = "Rich"
Resolution = 192
}
[Events]
{
0 = E "section Intro"
768 = E "phrase_start"
768 = E "lyric Hel-"
864 = E "lyric lo "
1152 = E "phrase_end"
}
[ExpertKeyboard]
{
0 = N 0 0
96 = N 7 48
}
[ExpertGHLGuitar]
{
0 = N 8 0
96 = N 3 0
192 = N 7 0
}
[ExpertDrums]
{
0 = N 0 0
0 = N 32 0
96 = N 5 0
192 = N 66 0
}
`).chart;

const keysTrack = richChart.tracks.find((t) => t.instrument === "keys")!;
check("keyboard section parsed", keysTrack.notes.length === 2, keysTrack.notes);
const ghlTrack = richChart.tracks.find((t) => t.instrument === "ghlGuitar")!;
check("GHL black-3 lane parsed", ghlTrack.notes.some((note) => note.type === 8));
check("GHL open note parsed", ghlTrack.notes.some((note) => note.type === 7));
const drumTrack = richChart.tracks.find((t) => t.instrument === "drums")!;
check("double kick parsed", drumTrack.notes.some((note) => note.doubleKick));
check("five-lane green tom parsed", drumTrack.notes.some((note) => note.type === 4 && !note.cymbal));
check("cymbal parsed", drumTrack.notes.some((note) => note.type === 2 && note.cymbal));

const richRoundTrip = parseChart(writeChart(richChart)).chart;
check(
  "keyboard round trip",
  richRoundTrip.tracks.find((t) => t.instrument === "keys")?.notes.length === 2,
);
check(
  "GHL round trip",
  Boolean(
    richRoundTrip.tracks.find((t) => t.instrument === "ghlGuitar")?.notes.some((n) => n.type === 8),
  ),
);
check(
  "double kick round trip",
  Boolean(
    richRoundTrip.tracks.find((t) => t.instrument === "drums")?.notes.some((n) => n.doubleKick),
  ),
);
check(
  "lyrics survive round trip",
  lyricLines(richRoundTrip).length === 1 &&
    displayLyricLine(lyricLines(richRoundTrip)[0]) === "Hello",
  lyricLines(richRoundTrip).map(displayLyricLine),
);

const lyricChart = parseChart(`[Song]
{
Name = "L"
}
[Events]
{
0 = E "phrase_start"
0 = E "lyric One "
192 = E "lyric two "
384 = E "phrase_end"
640 = E "section Verse"
}
`).chart;
check("lyric line grouped", lyricLines(lyricChart).length === 1, lyricLines(lyricChart).length);
setLyricLineText(lyricChart, lyricLines(lyricChart)[0], "Three new words");
check("lyric line rewritten", lyricLines(lyricChart)[0].words.length === 3, lyricLines(lyricChart)[0]);
check("section event untouched", lyricChart.events.some((event) => event.text === "section Verse"));
writeLyricLines(lyricChart, [
  { startTick: 960, endTick: 1344, words: [{ tick: 960, text: "Again " }] },
]);
check("lyrics replaced wholesale", lyricLines(lyricChart).length === 1 && lyricLines(lyricChart)[0].startTick === 960);
check("chart still has its section", lyricChart.events.some((event) => event.text === "section Verse"));

console.log("\n[MIDI chart import]");
const chartMidi = parseMidi(buildChartMidi());
const scan = scanMidiForChart(chartMidi);
const guitarScan = scan.tracks.find((entry) => entry.instrument === "guitar");
check("guitar track recognised", Boolean(guitarScan), scan.tracks.map((entry) => entry.trackName));
check("expert notes counted", guitarScan?.counts.Expert === 2, guitarScan?.counts);
check("vocals track recognised", scan.tracks.some((entry) => entry.instrument === "vocals"));
check("sections counted", scan.sections === 1, scan.sections);
check("lyrics counted", scan.lyricEvents === 2, scan.lyricEvents);

const midiResult = buildChartFromMidi(chartMidi, {
  trackIndexes: scan.tracks.filter((entry) => entry.importable).map((entry) => entry.trackIndex),
});
const guitarExpert = midiResult.chart.tracks.find(
  (t) => t.instrument === "guitar" && t.difficulty === "Expert",
)!;
check("midi guitar notes imported", guitarExpert.notes.length === 2, guitarExpert.notes);
check("midi star power imported", guitarExpert.phrases.length === 1, guitarExpert.phrases);
check("midi section imported", midiResult.chart.events.some((e) => e.text === "section Intro"));
check("midi lyrics imported", midiResult.lyrics === 2, midiResult.lyrics);
check("midi lyric phrase closed", midiResult.chart.events.some((e) => e.text === "phrase_end"));
const midiVocalTrack = midiResult.chart.tracks.find(
  (t) => t.instrument === "vocals" && t.difficulty === "Expert",
);
check(
  "midi vocal pitch notes imported",
  Boolean(
    midiVocalTrack &&
      midiVocalTrack.notes.length === 2 &&
      midiVocalTrack.notes.some((note) => note.type === 60 - 36) &&
      midiVocalTrack.notes.some((note) => note.type === 62 - 36),
  ),
  midiVocalTrack?.notes,
);
check("midi tempo imported", Math.round(midiResult.chart.bpms[0].bpm) === 120, midiResult.chart.bpms);

console.log("\n[TTML lyrics]");
const ttml = `<?xml version="1.0" encoding="UTF-8"?>
<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" itunes:timing="Word">
  <head><metadata><ttm:title>Test</ttm:title></metadata></head>
  <body>
    <div begin="00:00:01.000" end="00:00:04.000">
      <p begin="00:00:01.000" end="00:00:03.000" itunes:key="L1">
        <span begin="00:00:01.000" end="00:00:01.500">Hel</span>
        <span begin="00:00:01.500" end="00:00:02.000">lo </span>
        <span begin="00:00:02.000" end="00:00:02.500" ttm:role="x-bg">(ah)</span>
        <span begin="00:00:02.500" end="00:00:03.000">world</span>
      </p>
    </div>
  </body>
</tt>`;
const parsedTtml = parseTtml(ttml);
check("TTML line parsed", parsedTtml.lines.length === 1, parsedTtml.lines.length);
check("TTML words parsed", parsedTtml.lines[0]?.words.length === 3, parsedTtml.lines[0]?.words);
check("TTML syllable joined", parsedTtml.lines[0]?.words[0].text === "Hel-", parsedTtml.lines[0]?.words[0]);
check("TTML backing vocal skipped", parsedTtml.warnings.some((w) => w.includes("backing")));
const ttmlTiming = new Timing(192, [{ tick: 0, bpm: 120 }], [{ tick: 0, numerator: 4, denominator: 4 }]);
const ttmlLines = ttmlToLyricLines(parsedTtml, ttmlTiming);
check("TTML converted to ticks", ttmlLines[0].startTick === 384, ttmlLines[0].startTick);
check("TTML keeps word timing", ttmlLines[0].words[1].tick === 576, ttmlLines[0].words[1]);

console.log("\n[MIDI export round trip]");
const exported = parseMidi(writeMidi(richChart));
const exportedScan = scanMidiForChart(exported);
const exportedChart = buildChartFromMidi(exported, {
  trackIndexes: exportedScan.tracks.filter((entry) => entry.importable).map((entry) => entry.trackIndex),
}).chart;
const exportedDrums = exportedChart.tracks.find(
  (t) => t.instrument === "drums" && t.difficulty === "Expert",
)!;
check("midi export keeps drum notes", exportedDrums.notes.length === 4, exportedDrums.notes.length);
check("midi export keeps double kick", exportedDrums.notes.some((note) => note.doubleKick));
check("midi export keeps cymbal", exportedDrums.notes.some((note) => note.cymbal));
check(
  "midi export keeps green tom",
  exportedDrums.notes.some((note) => note.type === 4 && note.cymbal === false),
);
const exportedKeys = exportedChart.tracks.find(
  (t) => t.instrument === "keys" && t.difficulty === "Expert",
)!;
check("midi export keeps keys + open", exportedKeys.notes.length === 2, exportedKeys.notes);
const exportedGhl = exportedChart.tracks.find(
  (t) => t.instrument === "ghlGuitar" && t.difficulty === "Expert",
)!;
check("midi export keeps GHL black-3", exportedGhl.notes.some((note) => note.type === 8));
check(
  "midi export keeps lyrics",
  lyricLines(exportedChart).length === 1 && displayLyricLine(lyricLines(exportedChart)[0]) === "Hello",
  lyricLines(exportedChart).map(displayLyricLine),
);
check("midi export keeps tempo", Math.round(exportedChart.bpms[0].bpm) === 120, exportedChart.bpms);

console.log("\n[tempo detection]");
const sampleRate = 44100;
const seconds = 16;
const clicks = new Float32Array(sampleRate * seconds);
for (let beat = 0; beat * 0.5 < seconds - 0.1; beat++) {
  const start = Math.round(beat * 0.5 * sampleRate);
  for (let i = 0; i < 1400 && start + i < clicks.length; i++) {
    clicks[start + i] += Math.exp(-i / 220) * Math.sin(i * 0.32) * 0.9;
  }
}
const estimate = detectTempo(clicks, sampleRate);
check("tempo detected", Boolean(estimate), estimate);
check("tempo near 120", Math.abs((estimate?.bpm ?? 0) - 120) < 1, estimate?.bpm);
check("tempo confidence", (estimate?.confidence ?? 0) > 0.15, estimate?.confidence);
check("tempo first beat near start", (estimate?.firstBeatSeconds ?? 9) < 0.05, estimate?.firstBeatSeconds);

console.log("\n[tempo level lock]");
const lockedBpm = 123.456;
const lockedOffset = 0.137;
const lockedSamples = new Float32Array(sampleRate * 20);
for (let beat = 0; ; beat++) {
  const start = Math.round((lockedOffset + (beat * 60) / lockedBpm) * sampleRate);
  if (start >= lockedSamples.length - 1) break;
  for (let i = 0; i < 1400 && start + i < lockedSamples.length; i++) {
    lockedSamples[start + i] += Math.exp(-i / 220) * Math.sin(i * 0.32) * 0.9;
  }
}
const locked = detectTempo(lockedSamples, sampleRate, { preferredBpm: lockedBpm });
check("preferred tempo keeps its level", Math.abs((locked?.bpm ?? 0) - lockedBpm) < 0.02, locked?.bpm);
check("preferred tempo is sample-accurate", Math.abs((locked?.bpm ?? 0) - lockedBpm) < 0.01, locked?.bpm);
check("preferred tempo keeps the first beat", Math.abs((locked?.firstBeatSeconds ?? 9) - lockedOffset) < 0.02, locked?.firstBeatSeconds);

console.log("\n[tempo map detection]");
const clickTrack = (firstBpm: number, secondBpm: number, secondsPerHalf: number) => {
  const total = secondsPerHalf * 2;
  const samples = new Float32Array(sampleRate * total);
  let cursor = 0;
  while (cursor < samples.length) {
    const bpm = cursor / sampleRate < secondsPerHalf ? firstBpm : secondBpm;
    for (let i = 0; i < 1400 && cursor + i < samples.length; i++) {
      samples[cursor + i] += Math.exp(-i / 220) * Math.sin(i * 0.32) * 0.9;
    }
    cursor += Math.round((60 / bpm) * sampleRate);
  }
  return samples;
};

const mapSamples = clickTrack(120, 140, 30);
const tempoMap = detectTempoMap(mapSamples, sampleRate);
check("tempo map detected", Boolean(tempoMap), tempoMap);
check("tempo map starts at 0", tempoMap?.sections[0]?.startSeconds === 0, tempoMap?.sections[0]);
check("tempo map flags a change", tempoMap?.changes === true, tempoMap?.sections);
check(
  "tempo map keeps the opening 120",
  Boolean(tempoMap?.sections[0] && Math.abs(tempoMap.sections[0].bpm - 120) < 5),
  tempoMap?.sections,
);
check(
  "tempo map finds the later 140",
  Boolean(tempoMap?.sections.some((section) => section.startSeconds > 24 && Math.abs(section.bpm - 140) < 6)),
  tempoMap?.sections,
);

const feelMap = detectTempoMap(clickTrack(120, 160, 30), sampleRate);
check("metrical feel shift stays one tempo", feelMap?.changes === false, feelMap?.sections);

console.log("\n[tempo map guard]");
const chartTempoMap = [
  { tick: 0, bpm: 120 },
  { tick: 7680, bpm: 140 },
];
const oneTempo = {
  sections: [{ startSeconds: 0, bpm: 131.234, confidence: 0.5 }],
  bpm: 131.234,
  confidence: 0.5,
  firstBeatSeconds: 0.02,
  changes: false,
};
const twoTempos = {
  sections: [
    { startSeconds: 0, bpm: 120.001, confidence: 0.5 },
    { startSeconds: 30, bpm: 140.002, confidence: 0.4 },
  ],
  bpm: 129.5,
  confidence: 0.5,
  firstBeatSeconds: 0.02,
  changes: true,
};
check(
  "single detected tempo keeps a multi-tempo map",
  wouldCollapseTempoMap(chartTempoMap, oneTempo),
);
check(
  "multi-tempo detection may replace a multi-tempo map",
  wouldCollapseTempoMap(chartTempoMap, twoTempos) === false,
  wouldCollapseTempoMap(chartTempoMap, twoTempos),
);
check(
  "single-tempo chart takes a single detected tempo",
  wouldCollapseTempoMap([{ tick: 0, bpm: 120 }], oneTempo) === false,
  wouldCollapseTempoMap([{ tick: 0, bpm: 120 }], oneTempo),
);
check(
  "repeated bpm points are not a multi-tempo map",
  wouldCollapseTempoMap(
    [
      { tick: 0, bpm: 120 },
      { tick: 7680, bpm: 120 },
    ],
    oneTempo,
  ) === false,
);
check(
  "near-identical chart tempos are still one tempo",
  wouldCollapseTempoMap(
    [
      { tick: 0, bpm: 120 },
      { tick: 7680, bpm: 120.1 },
    ],
    oneTempo,
  ) === false,
);
check(
  "a map with an impossible tempo may be replaced",
  wouldCollapseTempoMap(
    [
      { tick: 0, bpm: 717.784 },
      { tick: 7680, bpm: 654.865 },
    ],
    oneTempo,
  ) === false,
);
const driftedOneTempo = {
  sections: [
    { bpm: 120.02 },
    { bpm: 120.06 },
    { bpm: 119.97 },
  ],
};
check(
  "near-identical detected tempos count as one",
  wouldCollapseTempoMap(chartTempoMap, driftedOneTempo) === true,
);

console.log("\n[beat tempo map]");
const steadyBeatMap = detectBeatTempoMap(clicks, sampleRate);
check("beat tempo map detected", Boolean(steadyBeatMap), steadyBeatMap);
check("beat tempo map followed beats", (steadyBeatMap?.beatCount ?? 0) > 24, steadyBeatMap?.beatCount);
check(
  "beat tempo map starts at 120",
  Math.abs((steadyBeatMap?.points[0]?.bpm ?? 0) - 120) < 1,
  steadyBeatMap?.points[0],
);
check(
  "beat tempo map points are on beats",
  Boolean(steadyBeatMap?.points.every((point) => Number.isInteger(point.beat))),
  steadyBeatMap?.points,
);
check(
  "steady song keeps a short tempo map",
  (steadyBeatMap?.points.length ?? 99) < 20,
  steadyBeatMap?.points.length,
);

const stepMap = detectBeatTempoMap(clickTrack(120, 140, 20), sampleRate);
check("beat tempo map handles a step", stepMap?.changes === true, stepMap?.points);
check(
  "beat tempo map keeps the opening tempo",
  Boolean(stepMap?.points.some((point) => point.seconds < 18 && Math.abs(point.bpm - 120) < 3)),
  stepMap?.points,
);
check(
  "beat tempo map follows the later tempo",
  Boolean(stepMap?.points.some((point) => point.seconds > 18 && Math.abs(point.bpm - 140) < 3)),
  stepMap?.points,
);

console.log("\n[beat tracking through tempo changes]");
const rampSamples = new Float32Array(sampleRate * 55);
let rampCursor = 0;
let rampBeats = 0;
while (rampCursor < rampSamples.length - 1) {
  const bpm = 100 + (40 * (rampCursor / sampleRate)) / 55;
  for (let i = 0; i < 1400 && rampCursor + i < rampSamples.length; i++) {
    rampSamples[rampCursor + i] += Math.exp(-i / 220) * Math.sin(i * 0.32) * 0.9;
  }
  rampCursor += Math.round((60 / bpm) * sampleRate);
  rampBeats += 1;
}
const rampMap = detectBeatTempoMap(rampSamples, sampleRate);
check("ramp beat map detected", Boolean(rampMap), rampMap);
check(
  "ramp keeps every beat",
  Math.abs((rampMap?.beatCount ?? 0) - rampBeats) <= 2,
  { tracked: rampMap?.beatCount, expected: rampBeats },
);
check(
  "ramp never reports an impossible tempo",
  Boolean(rampMap?.points.every((point) => point.bpm > 60 && point.bpm < 200)),
  rampMap?.points.filter((point) => point.bpm <= 60 || point.bpm >= 200).slice(0, 3),
);
check(
  "ramp starts near 100",
  Boolean(rampMap?.points[0] && Math.abs(rampMap.points[0].bpm - 100) < 5),
  rampMap?.points[0],
);
check(
  "ramp starts on the beat",
  (rampMap?.firstBeatSeconds ?? 9) < 0.05,
  rampMap?.firstBeatSeconds,
);
const lastRampPoint = rampMap?.points[rampMap.points.length - 1];
check(
  "ramp ends near 140",
  Boolean(lastRampPoint && Math.abs(lastRampPoint.bpm - 140) < 5),
  lastRampPoint,
);

const stepSamples = new Float32Array(sampleRate * 55);
let stepCursor = 0;
let stepBeats = 0;
while (stepCursor < stepSamples.length - 1) {
  const seconds = stepCursor / sampleRate;
  const bpm = seconds < 18 ? 90 : seconds < 36 ? 120 : 150;
  for (let i = 0; i < 1400 && stepCursor + i < stepSamples.length; i++) {
    stepSamples[stepCursor + i] += Math.exp(-i / 220) * Math.sin(i * 0.32) * 0.9;
  }
  stepCursor += Math.round((60 / bpm) * sampleRate);
  stepBeats += 1;
}
const multiStepMap = detectBeatTempoMap(stepSamples, sampleRate);
check("multi-step beat map detected", Boolean(multiStepMap), multiStepMap);
check(
  "multi-step keeps every beat",
  Math.abs((multiStepMap?.beatCount ?? 0) - stepBeats) <= 2,
  { tracked: multiStepMap?.beatCount, expected: stepBeats },
);
check(
  "multi-step starts at 90",
  Boolean(multiStepMap?.points[0] && Math.abs(multiStepMap.points[0].bpm - 90) < 1),
  multiStepMap?.points[0],
);
check(
  "multi-step tracks the middle 120",
  Boolean(multiStepMap?.points.some((point) => point.seconds > 18 && point.seconds < 36 && Math.abs(point.bpm - 120) < 1)),
  multiStepMap?.points.filter((point) => point.seconds > 18 && point.seconds < 36),
);
const lastStepPoint = multiStepMap?.points[multiStepMap.points.length - 1];
check(
  "multi-step ends at 150",
  Boolean(lastStepPoint && Math.abs(lastStepPoint.bpm - 150) < 1),
  lastStepPoint,
);

const levelStep = detectBeatTempoMap(clickTrack(120, 140, 24), sampleRate, { levelBpm: 120 });
check(
  "chart level keeps the opening tempo",
  Math.abs((levelStep?.points[0]?.bpm ?? 0) - 120) < 1,
  levelStep?.points[0],
);
check("chart level does not freeze tempo changes", levelStep?.changes === true, levelStep?.points);
const levelStepEnd = levelStep?.points[levelStep.points.length - 1];
check(
  "chart level still reaches 140",
  Boolean(levelStepEnd && Math.abs(levelStepEnd.bpm - 140) < 1),
  levelStepEnd,
);

const dropMap = detectBeatTempoMap(clickTrack(140, 100, 15), sampleRate);
check("tempo drop detected", dropMap?.changes === true, dropMap?.points);
check(
  "tempo drop keeps every beat",
  Math.abs((dropMap?.beatCount ?? 0) - 60) <= 2,
  dropMap?.beatCount,
);
const dropEnd = dropMap?.points[dropMap.points.length - 1];
check(
  "tempo drop ends at 100",
  Boolean(dropEnd && Math.abs(dropEnd.bpm - 100) < 1),
  dropEnd,
);

console.log("\n[realistic tempo mixes]");
const drumMix = (
  bpm: number,
  total: number,
  options: { sparseUntil?: number; breakdown?: [number, number]; offset?: number } = {},
): Float32Array => {
  const samples = new Float32Array(Math.round(total * sampleRate));
  let noiseState = 0x1234567;
  const noise = () => {
    noiseState = (noiseState * 1664525 + 1013904223) >>> 0;
    return (noiseState / 4294967296) * 2 - 1;
  };
  const period = 60 / bpm;
  const add = (time: number, kind: "kick" | "snare" | "hat" | "pad") => {
    const start = Math.round(time * sampleRate);
    if (start < 0 || start >= samples.length) return;
    if (kind === "kick") {
      for (let i = 0; i < sampleRate * 0.22 && start + i < samples.length; i++) {
        const t = i / sampleRate;
        samples[start + i] += Math.exp(-t / 0.075) * 0.95 * Math.sin(2 * Math.PI * 48 * t);
      }
    } else if (kind === "snare") {
      for (let i = 0; i < sampleRate * 0.16 && start + i < samples.length; i++) {
        const t = i / sampleRate;
        samples[start + i] +=
          Math.exp(-t / 0.045) * (noise() * 0.52 + Math.sin(2 * Math.PI * 187 * t) * 0.3);
      }
    } else if (kind === "hat") {
      for (let i = 0; i < sampleRate * 0.035 && start + i < samples.length; i++) {
        const t = i / sampleRate;
        samples[start + i] += Math.exp(-t / 0.012) * noise() * 0.17;
      }
    } else {
      for (let i = 0; i < sampleRate * 1.2 && start + i < samples.length; i++) {
        const t = i / sampleRate;
        const env = Math.min(1, t / 0.25) * Math.exp(-t / 0.8);
        samples[start + i] +=
          env * 0.08 *
          (Math.sin(2 * Math.PI * 261.6 * t) +
            0.7 * Math.sin(2 * Math.PI * 329.6 * t) +
            0.5 * Math.sin(2 * Math.PI * 392 * t));
      }
    }
  };
  const offset = options.offset ?? 0;
  for (let beat = 0; ; beat++) {
    const time = offset + beat * period;
    if (time > total - 0.2) break;
    const barBeat = beat % 4;
    const sparse = options.sparseUntil != null && time < options.sparseUntil;
    const broken =
      options.breakdown != null && time >= options.breakdown[0] && time < options.breakdown[1];
    add(time, "pad");
    if (sparse || broken) {
      if (barBeat === 0) add(time, "kick");
    } else {
      if (barBeat === 0 || barBeat === 2) add(time, "kick");
      if (barBeat === 1 || barBeat === 3) add(time, "snare");
      add(time + period / 2, "hat");
    }
  }
  return samples;
};

const mixMap = detectBeatTempoMap(drumMix(120, 32), sampleRate);
check("mix tempo is exact", Math.abs((mixMap?.points[0]?.bpm ?? 0) - 120) < 0.02, mixMap?.points[0]);
check("mix writes one tempo point", mixMap?.points.length === 1, mixMap?.points);
check("mix starts on the beat", (mixMap?.firstBeatSeconds ?? 9) < 0.03, mixMap?.firstBeatSeconds);
check("mix keeps every beat", Math.abs((mixMap?.beatCount ?? 0) - 64) <= 2, mixMap?.beatCount);

const sparseMix = detectBeatTempoMap(drumMix(118, 48, { sparseUntil: 20 }), sampleRate);
check(
  "sparse intro holds 118",
  Math.abs((sparseMix?.points[0]?.bpm ?? 0) - 118) < 0.3,
  sparseMix?.points,
);
check("sparse intro writes one tempo", (sparseMix?.points.length ?? 99) <= 2, sparseMix?.points);
check("sparse intro keeps every beat", Math.abs((sparseMix?.beatCount ?? 0) - 94) <= 2, sparseMix?.beatCount);

const breakMix = detectBeatTempoMap(drumMix(128, 48, { breakdown: [16, 28] }), sampleRate);
check(
  "breakdown holds its tempo",
  Math.abs((breakMix?.points[0]?.bpm ?? 0) - 128) < 0.3,
  breakMix?.points,
);
check("breakdown writes one tempo", (breakMix?.points.length ?? 99) <= 2, breakMix?.points);
check("breakdown keeps every beat", Math.abs((breakMix?.beatCount ?? 0) - 102) <= 2, breakMix?.beatCount);

const slowMix = detectBeatTempoMap(drumMix(50, 30), sampleRate);
check(
  "slow song keeps its tempo",
  Math.abs((slowMix?.points[0]?.bpm ?? 0) - 50) < 0.5,
  slowMix?.points,
);
check(
  "slow song keeps every beat",
  Math.abs((slowMix?.beatCount ?? 0) - 25) <= 2,
  slowMix?.beatCount,
);

const verySlowMix = detectBeatTempoMap(drumMix(40, 30), sampleRate, { levelBpm: 40 });
check(
  "a slow chart level is honored",
  Math.abs((verySlowMix?.points[0]?.bpm ?? 0) - 40) < 0.5,
  verySlowMix?.points,
);
check(
  "a slow chart level keeps every beat",
  Math.abs((verySlowMix?.beatCount ?? 0) - 20) <= 2,
  verySlowMix?.beatCount,
);

const lockedFast = detectBeatTempoMap(drumMix(180, 24), sampleRate, { preferredBpm: 180 });
check(
  "chart level locks a fast song",
  Math.abs((lockedFast?.points[0]?.bpm ?? 0) - 180) < 0.05,
  lockedFast?.points[0],
);
check(
  "chart level keeps the fast beat count",
  Math.abs((lockedFast?.beatCount ?? 0) - 72) <= 2,
  lockedFast?.beatCount,
);

const denseSteps = new Float32Array(sampleRate * 12);
const sixteenth = 60 / 180 / 4;
for (let step = 0; step * sixteenth < 12; step++) {
  const start = Math.round(step * sixteenth * sampleRate);
  const gain = step % 4 === 0 ? 0.3 : 1;
  for (let i = 0; i < 1200 && start + i < denseSteps.length; i++) {
    denseSteps[start + i] += gain * Math.exp(-i / 220) * Math.sin(i * 0.32) * 0.9;
  }
}
const denseMap = detectBeatTempoMap(denseSteps, sampleRate, { levelBpm: 180 });
check(
  "dense 16ths never exceed the tempo ceiling",
  Boolean(denseMap?.points.every((point) => point.bpm >= 60 && point.bpm <= 240)),
  denseMap?.points.filter((point) => point.bpm < 60 || point.bpm > 240),
);
check(
  "dense 16ths stay at the chart level",
  Math.abs((denseMap?.points[0]?.bpm ?? 0) - 180) < 2,
  denseMap?.points[0],
);
const corruptPreferred = detectBeatTempoMap(denseSteps, sampleRate, { preferredBpm: 700 });
check(
  "a corrupt chart BPM is ignored",
  Boolean(corruptPreferred?.points.every((point) => point.bpm >= 60 && point.bpm <= 240)),
  corruptPreferred?.points,
);
const corruptLevel = detectBeatTempoMap(denseSteps, sampleRate, { levelBpm: 700 });
check(
  "a corrupt chart level is ignored",
  Boolean(corruptLevel?.points.every((point) => point.bpm >= 30 && point.bpm <= 240)),
  corruptLevel?.points,
);

console.log("\n[dense note placement]");
const dense16 = Array.from({ length: 41 }, (_, index) => ({
  id: `dense${index}`,
  tick: index * 48,
  type: 4,
  length: 0,
}));
const betweenNotes = findPlacementTick(24, 192, 16, dense16, 4);
check("dense 1/16 click between notes places a note", betweenNotes === 24, betweenNotes);
check(
  "dense 1/16 placement is not on an existing note",
  betweenNotes !== null && !laneOccupied(dense16, betweenNotes, 4),
  betweenNotes,
);
const occupiedPlacements: { tick: number; placed: number | null }[] = [];
for (let tick = 1; tick < 192; tick += 5) {
  const placed = findPlacementTick(tick, 192, 16, dense16, 4);
  if (placed === null || laneOccupied(dense16, placed, 4)) occupiedPlacements.push({ tick, placed });
}
check(
  "dense 1/16 clicks never land on an existing note",
  occupiedPlacements.length === 0,
  occupiedPlacements.slice(0, 4),
);
const sustainedNote = [{ id: "sustain", tick: 0, type: 4, length: 192 }];
check(
  "a sustain covers its tail but not its end tick",
  laneOccupied(sustainedNote, 96, 4) && !laneOccupied(sustainedNote, 192, 4),
);
check(
  "a click inside a sustain is not placed as a new note",
  findPlacementTick(96, 192, 16, sustainedNote, 4) === null,
  findPlacementTick(96, 192, 16, sustainedNote, 4),
);
const emptyLanePlacement = findPlacementTick(140, 192, 16, [], 4);
check("an empty lane keeps the selected snap", emptyLanePlacement === 144, emptyLanePlacement);

console.log("\n[star power suggestion]");
const spTiming = new Timing(192, [{ tick: 0, bpm: 120 }], [{ tick: 0, numerator: 4, denominator: 4 }]);
const spNotes = [];
for (let measure = 0; measure < 24; measure++) {
  const dense = measure >= 4 && measure <= 7;
  const count = dense ? 10 : 1;
  for (let i = 0; i < count; i++) {
    spNotes.push({ id: uid(), tick: measure * 768 + i * 60, type: i % 5, length: 0 });
  }
}
const spSuggestions = suggestStarPower(spNotes, spTiming);
check("star power suggested", spSuggestions.length >= 1, spSuggestions);
check(
  "star power on the dense bars",
  spSuggestions.some((entry) => entry.tick >= 4 * 768 && entry.tick < 6 * 768),
  spSuggestions,
);
check(
  "star power is phrase length",
  spSuggestions.every((entry) => entry.length === 384 * 4),
  spSuggestions,
);
const spExisting = [{ id: uid("p"), tick: 4 * 768, length: 2 * 768, kind: "starpower" as const }];
const spAvoiding = suggestStarPower(spNotes, spTiming, spExisting);
check(
  "star power avoids existing phrases and counts them against the cap",
  spAvoiding.length === 0 && spAvoiding.every((entry) => entry.tick >= 4 * 768 + 2 * 768 || entry.tick + entry.length <= 4 * 768),
  spAvoiding,
);
const spAtLimit = suggestStarPower(
  spNotes,
  spTiming,
  Array.from({ length: 10 }, (_, index) => ({
    id: uid("p"),
    tick: index * 2 * 768,
    length: 2 * 768,
    kind: "starpower" as const,
  })),
);
check("existing star power fills the auto-suggestion limit", spAtLimit.length === 0, spAtLimit);

const spMergeTiming = spTiming;
const spMergeNotes = [];
for (let measure = 0; measure < 64; measure++) {
  const dense = (measure >= 4 && measure <= 7) || (measure >= 30 && measure <= 33) || (measure >= 52 && measure <= 55);
  const count = dense ? 10 : 1;
  for (let i = 0; i < count; i++) {
    spMergeNotes.push({ id: uid(), tick: measure * 768 + i * 60, type: i % 5, length: 0 });
  }
}
const spManualPhrase = { id: "manual", tick: 16 * 768, length: 2 * 768, kind: "starpower" as const };
const spManualCapacity = starPowerCapacity(spMergeNotes, spMergeTiming, [spManualPhrase]);
check(
  "hand-made phrases count against the auto-suggestion limit",
  spManualCapacity !== null && spManualCapacity.used === 1 && spManualCapacity.limit === 3,
  spManualCapacity,
);
const spAutoCapacity = starPowerCapacity(spMergeNotes, spMergeTiming, [
  { id: "auto-old", tick: 4 * 768, length: 2 * 768, kind: "starpower" as const, auto: true },
]);
check(
  "previous auto suggestions do not count against the limit",
  spAutoCapacity !== null && spAutoCapacity.used === 0 && spAutoCapacity.remaining === spAutoCapacity.limit,
  spAutoCapacity,
);
const spFresh = suggestStarPower(spMergeNotes, spMergeTiming, [spManualPhrase]);
let spMergeId = 0;
const spFirst = withStarPowerSuggestions([spManualPhrase], spFresh, () => `auto${spMergeId++}`);
const spSecond = withStarPowerSuggestions(spFirst, spFresh, () => `auto${spMergeId++}`);
const autoCount = (phrases: { auto?: boolean }[]) =>
  phrases.filter((phrase) => phrase.auto).length;
check("auto star power has suggestions to merge", spFresh.length === 2, spFresh);
check(
  "pressing auto star power twice replaces its own suggestions",
  autoCount(spFirst) === spFresh.length &&
    autoCount(spSecond) === spFresh.length &&
    spSecond.length === spFirst.length,
  { fresh: spFresh.length, first: spFirst.length, second: spSecond.length },
);
check(
  "auto star power never removes hand-made phrases",
  spSecond.some((phrase) => phrase.id === "manual"),
  spSecond,
);
const spResized = { id: "resized", tick: 30 * 768, length: 3 * 768, kind: "starpower" as const };
const spResizedExisting = [spManualPhrase, spResized];
const spFreshWithResized = suggestStarPower(spMergeNotes, spMergeTiming, spResizedExisting);
const spKept = withStarPowerSuggestions(spResizedExisting, spFreshWithResized, () => `auto${spMergeId++}`);
check(
  "a resized (now hand-made) suggestion survives a refresh",
  spKept.some((phrase) => phrase.id === "resized" && phrase.length === 3 * 768),
  spKept,
);
check(
  "a refresh does not duplicate a resized suggestion",
  spKept.filter((phrase) => phrase.auto).length === spFreshWithResized.length &&
    spKept.length === spFreshWithResized.length + 2,
  spKept,
);
const spResizedCapacity = starPowerCapacity(spMergeNotes, spMergeTiming, spResizedExisting);
check("a resized suggestion counts as hand-made", spResizedCapacity?.used === 2, spResizedCapacity);
const spAvoided = suggestStarPower(spMergeNotes, spMergeTiming, [], {
  avoid: [{ tick: 4 * 768, length: 2 * 768 }],
});
check(
  "deleted star power stays clear, including its surroundings",
  spAvoided.length > 0 && spAvoided.every((entry) => entry.tick >= 8 * 768),
  spAvoided,
);
const spReconsidered = suggestStarPower(spMergeNotes, spMergeTiming);
check(
  "clearing deleted ranges lets the spot be suggested again",
  spReconsidered.some((entry) => entry.tick === 4 * 768),
  spReconsidered,
);
const spRoundChart = createEmptyChart();
const spRoundTrack = ensureTrack(spRoundChart, "guitar", "Expert");
spRoundTrack.phrases = spKept;
spRoundTrack.starPowerSkips = [{ tick: 12 * 768, length: 2 * 768 }];
const spRoundBack = sanitizeChart(JSON.parse(JSON.stringify(spRoundChart))).tracks.find(
  (entry) => entry.instrument === "guitar" && entry.difficulty === "Expert",
);
check(
  "auto suggestion flags survive project save/load",
  spRoundBack?.phrases.some((phrase) => phrase.auto === true) === true,
  spRoundBack?.phrases,
);
check(
  "deleted star power ranges survive project save/load",
  spRoundBack?.starPowerSkips?.[0]?.tick === 12 * 768,
  spRoundBack?.starPowerSkips,
);
const spBadSkips = sanitizeChart({
  ...JSON.parse(JSON.stringify(spRoundChart)),
  tracks: spRoundChart.tracks.map((track) =>
    track.instrument === "guitar" && track.difficulty === "Expert"
      ? { ...track, starPowerSkips: [{ tick: 5, length: 2 }, { tick: "x", length: 1 }, { tick: 3, length: 0 }] }
      : track,
  ),
}).tracks.find((track) => track.instrument === "guitar" && track.difficulty === "Expert");
check(
  "invalid deleted ranges are dropped on load",
  spBadSkips?.starPowerSkips?.length === 1 && spBadSkips.starPowerSkips[0].tick === 5,
  spBadSkips?.starPowerSkips,
);
const spEmptySkips = sanitizeChart({
  ...JSON.parse(JSON.stringify(spRoundChart)),
  tracks: spRoundChart.tracks.map((track) =>
    track.instrument === "guitar" && track.difficulty === "Expert"
      ? { ...track, starPowerSkips: [] }
      : track,
  ),
}).tracks.find((track) => track.instrument === "guitar" && track.difficulty === "Expert");
check(
  "an empty deleted-range list loads as none",
  spEmptySkips?.starPowerSkips === undefined,
  spEmptySkips?.starPowerSkips,
);
const spDuplicateIds = sanitizeChart({
  ...JSON.parse(JSON.stringify(spRoundChart)),
  tracks: spRoundChart.tracks.map((track) =>
    track.instrument === "guitar" && track.difficulty === "Expert"
      ? { ...track, phrases: track.phrases.map((phrase) => ({ ...phrase, id: "dup" })) }
      : track,
  ),
}).tracks.find((track) => track.instrument === "guitar" && track.difficulty === "Expert");
check(
  "sanitising gives every phrase a unique id",
  new Set(spDuplicateIds?.phrases.map((phrase) => phrase.id)).size === spDuplicateIds?.phrases.length,
  spDuplicateIds?.phrases.map((phrase) => phrase.id),
);

console.log("\n[JSON round trip]");
const project = JSON.parse(JSON.stringify(chart));
const revived = sanitizeChart(project);
check("all tracks survive", revived.tracks.length === chart.tracks.length);
check("guitar notes survive", (revived.tracks.find((t) => t.instrument === "guitar" && t.difficulty === "Expert")?.notes.length ?? 0) === 5);

console.log("\n[score import]");
const scoreNoteXml = (fret: number) =>
  `<note><pitch><step>E</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type><notations><technical><string>1</string><fret>${fret}</fret></technical></notations></note>`;
const scoreXml = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <work><work-title>Bar Test</work-title></work>
  <part-list><score-part id="P1"><part-name>Lead Guitar</part-name></score-part></part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
      <sound tempo="120"/>
      ${[0, 1, 2, 3].map(scoreNoteXml).join("")}
    </measure>
    <measure number="2">
      ${[0, 1, 2, 3].map(scoreNoteXml).join("")}
    </measure>
  </part>
</score-partwise>`;
const scoreImport = await readScoreFile(
  new TextEncoder().encode(scoreXml).buffer as ArrayBuffer,
);
const scoreTicks = scoreImport.midi.tracks[0]?.notes.map((note) => note.startTick) ?? [];
check("score import keeps every note", scoreTicks.length === 8, scoreTicks);
check("score import spans both bars", Math.max(...scoreTicks) >= 3840, scoreTicks);
check(
  "score import keeps absolute bar timing",
  new Set(scoreTicks).size >= 5,
  scoreTicks,
);

console.log("\n[pro keys and harmony vocals]");
check(
  "keyboard names map to Pro Keys",
  instrumentForName("Piano") === "proKeys" &&
    instrumentForName("Pro Keys") === "proKeys" &&
    instrumentForName("Synth Pad") === "proKeys",
);
check("Rock Band keys stay five-lane", instrumentForName("PART KEYS") === "keys");
check(
  "Pro Keys keys use the Rock Band section colours",
  INSTRUMENTS.proKeys.lanes.length === 25 &&
    proKeysSection(0).name === "Red" &&
    proKeysSection(4).name === "Red" &&
    proKeysSection(5).name === "Yellow" &&
    proKeysSection(11).name === "Yellow" &&
    proKeysSection(12).name === "Blue" &&
    proKeysSection(16).name === "Blue" &&
    proKeysSection(17).name === "Green" &&
    proKeysSection(23).name === "Green" &&
    proKeysSection(24).name === "Orange" &&
    INSTRUMENTS.proKeys.lanes[0].color === "#ff4d5a" &&
    INSTRUMENTS.proKeys.lanes[5].color === "#ffd23f" &&
    INSTRUMENTS.proKeys.lanes[12].color === "#3fa9ff" &&
    INSTRUMENTS.proKeys.lanes[17].color === "#3ddc60" &&
    INSTRUMENTS.proKeys.lanes[24].color === "#ff9330" &&
    INSTRUMENTS.proKeys.lanes[1].color !== proKeysKeyColor(0) &&
    isBlackKey(1) &&
    !isBlackKey(0) &&
    pitchLabel(60) === "C3" &&
    INSTRUMENTS.proKeys.lanes[12].name === "C3" &&
    INSTRUMENTS.proKeys.lanes[24].name === "C4",
  INSTRUMENTS.proKeys.lanes,
);
check(
  "vocal parts have a piano row below the lyrics",
  timelineHeight(INSTRUMENTS.vocals) === TOP_BAND_H + LYRICS_H + PIANO_H &&
    timelineHeight(INSTRUMENTS.vocals) === VOCAL_PIANO_TOP + PIANO_H &&
    timelineHeight(INSTRUMENTS.harm2) === timelineHeight(INSTRUMENTS.vocals) &&
    timelineHeight(INSTRUMENTS.guitar) === TOP_BAND_H + 5 * 26 + 18 &&
    vocalPitchAtY(vocalPitchCenter(60)) === 60 &&
    vocalPitchAtY(vocalPitchCenter(VOCAL_MIN_PITCH)) === VOCAL_MIN_PITCH &&
    vocalPitchAtY(vocalPitchCenter(VOCAL_MAX_PITCH)) === VOCAL_MAX_PITCH &&
    vocalPitchAtY(VOCAL_PIANO_TOP - 1) === null &&
    vocalPitchAtY(VOCAL_PIANO_TOP + PIANO_H) === null &&
    vocalPitchType(60) === 60 - VOCAL_MIN_PITCH &&
    vocalPitchType(200) === VOCAL_MAX_PITCH - VOCAL_MIN_PITCH &&
    vocalPitchType(0) === 0,
  {
    vocals: timelineHeight(INSTRUMENTS.vocals),
    guitar: timelineHeight(INSTRUMENTS.guitar),
  },
);
check(
  "harmony and backing names map to vocals",
  instrumentForName("HARM1") === "vocals" &&
    instrumentForName("Backing Vocals") === "vocals" &&
    instrumentForName("Lead Vocals") === "vocals",
);

const pianoMidi: MidiFile = {
  ppq: 480,
  tempos: [{ tick: 0, usPerQuarter: 500000 }],
  timeSigs: [{ tick: 0, numerator: 4, denominator: 4 }],
  tracks: [
    {
      index: 0,
      name: "Piano",
      programs: new Set([0]),
      texts: [],
      notes: [
        { startTick: 0, endTick: 480, pitch: 60, velocity: 100, channel: 0 },
        { startTick: 0, endTick: 480, pitch: 64, velocity: 100, channel: 0 },
        { startTick: 0, endTick: 480, pitch: 67, velocity: 100, channel: 0 },
        { startTick: 480, endTick: 720, pitch: 36, velocity: 100, channel: 0 },
        { startTick: 960, endTick: 1440, pitch: 84, velocity: 100, channel: 0 },
        { startTick: 0, endTick: 10, pitch: 2, velocity: 100, channel: 0 },
      ],
    },
  ],
};
const proKeys = autoChartMidi(pianoMidi, { ...tabOptions, trackIndex: 0, instrument: "proKeys" });
check(
  "Pro Keys keeps absolute pitches",
  proKeys.notes.length === 5 &&
    [12, 16, 19].every((type) => proKeys.notes.some((note) => note.tick === 0 && note.type === type)),
  proKeys.notes,
);
check(
  "Pro Keys wraps octaves into 48-72",
  proKeys.notes.some((note) => note.tick === 192 && note.type === 0) &&
    proKeys.notes.some((note) => note.tick === 384 && note.type === 24),
  proKeys.notes,
);
check(
  "Pro Keys ignores range markers and keeps sustains",
  proKeys.notes.every((note) => note.type >= 0 && note.type <= 24 && note.length > 0),
  proKeys.notes,
);
const pkContext = { resolution: 192, bpmAtTick: () => 120 };
const proKeysEasy = simplifyNotesFor("proKeys", proKeys.notes, "Easy", pkContext);
check(
  "Pro Keys Easy folds into 17 keys with no sustains",
  proKeysEasy.length > 0 && proKeysEasy.every((note) => note.type <= 16 && note.length === 0),
  proKeysEasy,
);
const proKeysMedium = simplifyNotesFor("proKeys", proKeys.notes, "Medium", pkContext);
check(
  "Pro Keys Medium keeps single notes inside 17 keys",
  proKeysMedium.length > 0 &&
    proKeysMedium.every((note) => note.type <= 16) &&
    new Set(proKeysMedium.map((note) => note.tick)).size === proKeysMedium.length,
  proKeysMedium,
);
const proKeysHard = simplifyNotesFor("proKeys", proKeys.notes, "Hard", pkContext);
check(
  "Pro Keys Hard keeps the full key range",
  proKeysHard.some((note) => note.type > 16),
  proKeysHard,
);

const pkChart = createEmptyChart();
pkChart.resolution = 192;
ensureTrack(pkChart, "proKeys", "Expert").notes = proKeys.notes.map((note) => ({ ...note, id: uid() }));
for (const difficulty of ["Hard", "Medium", "Easy"] as const) {
  ensureTrack(pkChart, "proKeys", difficulty).notes = simplifyNotesFor(
    "proKeys",
    proKeys.notes,
    difficulty,
    pkContext,
  ).map((note) => ({ ...note, id: uid() }));
}
const pkMidi = parseMidi(writeMidi(pkChart));
const pkNames = pkMidi.tracks.map((track) => track.name);
check(
  "Pro Keys writes all four difficulty tracks",
  ["PART REAL_KEYS_X", "PART REAL_KEYS_H", "PART REAL_KEYS_M", "PART REAL_KEYS_E"].every((name) =>
    pkNames.includes(name),
  ),
  pkNames,
);
const pkExpertOut = pkMidi.tracks.find((track) => track.name === "PART REAL_KEYS_X")!;
check(
  "Pro Keys Expert track keeps pitches and range shifts",
  pkExpertOut.notes.filter((note) => note.pitch >= 48).length === 5 &&
    pkExpertOut.notes.some((note) => note.pitch === 0 && note.startTick === 192) &&
    pkExpertOut.notes.some((note) => note.pitch === 9 && note.startTick === 384),
  pkExpertOut.notes,
);
const pkMediumOut = pkMidi.tracks.find((track) => track.name === "PART REAL_KEYS_M")!;
check(
  "Pro Keys Medium track has only the opening range marker",
  pkMediumOut.notes.filter((note) => note.pitch <= 9).length === 1 &&
    pkMediumOut.notes.some((note) => note.pitch <= 9 && note.startTick === 0),
  pkMediumOut.notes,
);
const pkScan = scanMidiForChart(pkMidi);
const pkSuffix: Record<Difficulty, string> = { Expert: "X", Hard: "H", Medium: "M", Easy: "E" };
const pkPlayable = (name: string) =>
  pkMidi.tracks
    .find((track) => track.name === name)!
    .notes.filter((note) => note.pitch >= 48 && note.pitch <= 72);
check(
  "Pro Keys tracks scan as Pro Keys per difficulty",
  (["Expert", "Hard", "Medium", "Easy"] as const).every((difficulty) => {
    const name = `PART REAL_KEYS_${pkSuffix[difficulty]}`;
    const entry = pkScan.tracks.find((track) => track.trackName === name);
    return Boolean(
      entry &&
        entry.instrument === "proKeys" &&
        entry.difficulty === difficulty &&
        entry.importable &&
        entry.counts[difficulty] === pkPlayable(name).length &&
        entry.total === pkPlayable(name).length,
    );
  }),
  pkScan.tracks.map((entry) => [entry.trackName, entry.instrument, entry.difficulty, entry.total]),
);
const pkImported = buildChartFromMidi(pkMidi, {
  trackIndexes: pkScan.tracks
    .filter((entry) => entry.importable && entry.total > 0)
    .map((entry) => entry.trackIndex),
});
check(
  "chart import keeps Pro Keys notes on every difficulty",
  (["Expert", "Hard", "Medium", "Easy"] as const).every((difficulty) => {
    const source = pkPlayable(`PART REAL_KEYS_${pkSuffix[difficulty]}`);
    const imported = pkImported.chart.tracks.find(
      (track) => track.instrument === "proKeys" && track.difficulty === difficulty,
    );
    return Boolean(
      imported &&
        imported.notes.length === source.length &&
        source.every((note) =>
          imported.notes.some(
            (out) =>
              out.tick === note.startTick &&
              out.type === note.pitch - 48 &&
              out.length === note.endTick - note.startTick,
          ),
        ),
    );
  }),
  pkImported.chart.tracks
    .filter((track) => track.instrument === "proKeys")
    .map((track) => [track.difficulty, track.notes.length]),
);
check(
  "Pro Keys range markers import as range shifts, not notes",
  pkExpertOut.notes.filter((note) => note.pitch <= 9).length === 3 &&
    pkImported.chart.tracks
      .filter((track) => track.instrument === "proKeys")
      .every((track) => track.notes.every((note) => note.type >= 0 && note.type <= 24)) &&
    pkImported.chart.tracks.find(
      (track) => track.instrument === "proKeys" && track.difficulty === "Expert",
    )?.notes.length === pkPlayable("PART REAL_KEYS_X").length,
  pkImported.chart.tracks
    .filter((track) => track.instrument === "proKeys")
    .map((track) => [track.difficulty, track.notes.length]),
);
const zeroChart = createEmptyChart();
const zeroTrack = ensureTrack(zeroChart, "guitar", "Expert");
zeroTrack.notes.push(
  { id: uid(), tick: 0, type: 0, length: 0 },
  { id: uid(), tick: 384, type: 2, length: 0 },
);
const zeroMidi = parseMidi(writeMidi(zeroChart));
const zeroGuitar = zeroMidi.tracks.find((track) => track.name === "PART GUITAR")!;
check(
  "zero-length notes get a note-off in MIDI",
  zeroGuitar.notes.length === 2 &&
    zeroGuitar.notes[0].endTick === 1 &&
    zeroGuitar.notes[1].endTick === 385,
  zeroGuitar.notes,
);

const leadVocalNotes = [
  { startTick: 0, endTick: 240, pitch: 60, velocity: 100, channel: 0 },
  { startTick: 240, endTick: 480, pitch: 62, velocity: 100, channel: 0 },
  { startTick: 480, endTick: 960, pitch: 65, velocity: 100, channel: 0 },
];
const leadVocalTexts = [
  { tick: 0, text: "Hel-", kind: "lyric" as const },
  { tick: 240, text: "lo", kind: "lyric" as const },
  { tick: 480, text: "world", kind: "lyric" as const },
];
const backingVocalNotes = [
  { startTick: 0, endTick: 240, pitch: 64, velocity: 100, channel: 0 },
  { startTick: 480, endTick: 960, pitch: 67, velocity: 100, channel: 0 },
];
const backingVocalTexts = [
  { tick: 0, text: "ooh", kind: "lyric" as const },
  { tick: 480, text: "ah", kind: "lyric" as const },
];
const harmonyMidi: MidiFile = {
  ppq: 480,
  tempos: [{ tick: 0, usPerQuarter: 500000 }],
  timeSigs: [{ tick: 0, numerator: 4, denominator: 4 }],
  tracks: [
    {
      index: 0,
      name: "Backing Vocals",
      programs: new Set(),
      texts: backingVocalTexts,
      notes: backingVocalNotes,
    },
    {
      index: 1,
      name: "Lead Vocals",
      programs: new Set(),
      texts: leadVocalTexts,
      notes: leadVocalNotes,
    },
  ],
};
const harmonySet = autoChartTrackSet(
  harmonyMidi,
  [
    { trackIndex: 1, instrument: "vocals" },
    { trackIndex: 0, instrument: "vocals" },
  ],
  { resolution: 192 },
);
const leadEntry = harmonySet.tracks.find((entry) => entry.instrument === "vocals");
const harm1Entry = harmonySet.tracks.find((entry) => entry.instrument === "harm1");
const harm2Entry = harmonySet.tracks.find((entry) => entry.instrument === "harm2");
check(
  "two vocal tracks split into lead, HARM1 and HARM2",
  Boolean(leadEntry && harm1Entry && harm2Entry) &&
    harmonySet.tracks.map((entry) => entry.instrument).join(",") === "vocals,harm1,harm2",
  harmonySet.tracks.map((entry) => entry.instrument),
);
check("lead vocal is chosen by name", leadEntry?.trackName === "Lead Vocals", leadEntry?.trackName);
check(
  "HARM1 carries the lead notes and lyrics",
  Boolean(
    harm1Entry &&
      leadEntry &&
      harm1Entry.notes.length === leadEntry.notes.length &&
      harm1Entry.events.some((event) => event.text === "lyric Hel-"),
  ),
  harm1Entry?.events,
);
check(
  "backing vocal becomes HARM2",
  Boolean(
    harm2Entry &&
      harm2Entry.notes.length === 2 &&
      harm2Entry.notes[0].type === 64 - 36 &&
      harm2Entry.events.some((event) => event.text === "lyric ooh"),
  ),
  harm2Entry,
);
const harm1Spans = harm1Entry ? phraseSpansFromEvents(harm1Entry.events) : [];
check(
  "HARM1 phrases cover HARM2 notes",
  Boolean(
    harm2Entry &&
      harm1Spans.length > 0 &&
      harm2Entry.notes.every((note) =>
        harm1Spans.some((span) => note.tick >= span.start && note.tick <= span.end),
      ),
  ),
  { harm1Spans, harm2Notes: harm2Entry?.notes },
);

const multiChannelMidi: MidiFile = {
  ppq: 480,
  tempos: [{ tick: 0, usPerQuarter: 500000 }],
  timeSigs: [{ tick: 0, numerator: 4, denominator: 4 }],
  tracks: [
    {
      index: 0,
      name: "Vocals",
      programs: new Set(),
      texts: [...leadVocalTexts, ...backingVocalTexts],
      notes: [
        ...leadVocalNotes,
        ...backingVocalNotes.map((note) => ({ ...note, pitch: note.pitch + 7, channel: 1 })),
      ],
    },
  ],
};
const channelSet = autoChartTrackSet(
  multiChannelMidi,
  [{ trackIndex: 0, instrument: "vocals" }],
  { resolution: 192 },
);
check(
  "one MIDI vocal track with two channels splits into parts",
  channelSet.tracks.map((entry) => entry.instrument).join(",") === "vocals,harm1,harm2" &&
    channelSet.tracks[2]?.notes.length === 2,
  channelSet.tracks.map((entry) => ({ instrument: entry.instrument, notes: entry.notes.length })),
);

const rbVocalMidi: MidiFile = {
  ppq: 480,
  tempos: [{ tick: 0, usPerQuarter: 500000 }],
  timeSigs: [{ tick: 0, numerator: 4, denominator: 4 }],
  tracks: [
    { index: 0, name: "PART VOCALS", programs: new Set(), texts: leadVocalTexts, notes: leadVocalNotes },
    { index: 1, name: "HARM1", programs: new Set(), texts: leadVocalTexts, notes: leadVocalNotes },
    { index: 2, name: "HARM2", programs: new Set(), texts: backingVocalTexts, notes: backingVocalNotes },
    {
      index: 3,
      name: "HARM3",
      programs: new Set(),
      texts: [{ tick: 480, text: "hey", kind: "lyric" as const }],
      notes: [{ startTick: 480, endTick: 720, pitch: 71, velocity: 100, channel: 0 }],
    },
  ],
};
const rbSet = autoChartTrackSet(
  rbVocalMidi,
  [0, 1, 2, 3].map((trackIndex) => ({ trackIndex, instrument: "vocals" as const })),
  { resolution: 192 },
);
check(
  "Rock Band vocal tracks split into lead and three harmonies",
  rbSet.tracks.map((entry) => entry.instrument).join(",") === "vocals,harm1,harm2,harm3",
  rbSet.tracks.map((entry) => entry.instrument),
);
check(
  "duplicate HARM1 copy is skipped",
  rbSet.skipped.some((entry) => entry.reason.includes("repeats another vocal part")),
  rbSet.skipped,
);
const rbHarm2 = rbSet.tracks.find((entry) => entry.instrument === "harm2");
const rbHarm3 = rbSet.tracks.find((entry) => entry.instrument === "harm3");
check(
  "HARM3 keeps its notes and lyric without phrases",
  Boolean(
    rbHarm3 &&
      rbHarm3.notes.length === 1 &&
      rbHarm3.notes[0].type === 71 - 36 &&
      rbHarm3.events.some((event) => event.text === "lyric hey") &&
      !rbHarm3.events.some((event) => event.text === "phrase_start" || event.text === "phrase_end"),
  ),
  rbHarm3,
);
const rbHarm2Spans = rbHarm2 ? phraseSpansFromEvents(rbHarm2.events) : [];
check(
  "HARM2 phrases cover HARM3 notes",
  Boolean(rbHarm3 && rbHarm2Spans.some((span) => span.start <= 192 && span.end >= 192)),
  { rbHarm2Spans, harm3: rbHarm3?.notes },
);

const vocalOutChart = createEmptyChart();
vocalOutChart.resolution = 192;
const outLead = rbSet.tracks.find((entry) => entry.instrument === "vocals")!;
ensureTrack(vocalOutChart, "vocals", "Expert").notes = outLead.notes.map((note) => ({ ...note, id: uid() }));
vocalOutChart.events = outLead.events.map((event) => ({ ...event, id: uid("e") }));
for (const entry of rbSet.tracks.filter(
  (item) => item.instrument === "harm1" || item.instrument === "harm2" || item.instrument === "harm3",
)) {
  const track = ensureTrack(vocalOutChart, entry.instrument, "Expert");
  track.notes = entry.notes.map((note) => ({ ...note, id: uid() }));
  track.events = entry.events.map((event) => ({ ...event, id: uid("e") }));
}
const vocalMidiOut = parseMidi(writeMidi(vocalOutChart));
const vocalNamesOut = vocalMidiOut.tracks.map((track) => track.name);
const vocIndex = vocalNamesOut.indexOf("PART VOCALS");
const h1Index = vocalNamesOut.indexOf("HARM1");
const h2Index = vocalNamesOut.indexOf("HARM2");
const h3Index = vocalNamesOut.indexOf("HARM3");
check(
  "MIDI writes vocals and harmonies in order",
  vocIndex >= 0 && vocIndex < h1Index && h1Index < h2Index && h2Index < h3Index,
  vocalNamesOut,
);
const vocOut = vocalMidiOut.tracks[vocIndex];
const h1Out = vocalMidiOut.tracks[h1Index];
const h2Out = vocalMidiOut.tracks[h2Index];
const h3Out = vocalMidiOut.tracks[h3Index];
check(
  "PART VOCALS exports pitches, phrases and lyrics",
  Boolean(
    vocOut &&
      vocOut.notes.filter((note) => note.pitch === 105).length === 1 &&
      [60, 62, 65].every((pitch) => vocOut.notes.some((note) => note.pitch === pitch)) &&
      ["Hel-", "lo", "world"].every((word) =>
        vocOut.texts.some((event) => event.kind === "lyric" && event.text === word),
      ),
  ),
  vocOut,
);
check(
  "HARM1 exports the lead line and shared phrases",
  Boolean(
    h1Out &&
      h1Out.notes.filter((note) => note.pitch === 105).length === 1 &&
      [60, 62, 65].every((pitch) => h1Out.notes.some((note) => note.pitch === pitch)),
  ),
  h1Out,
);
check(
  "HARM2 exports backing pitches, phrases and lyrics",
  Boolean(
    h2Out &&
      h2Out.notes.some((note) => note.pitch === 105) &&
      [64, 67].every((pitch) => h2Out.notes.some((note) => note.pitch === pitch)) &&
      h2Out.texts.some((event) => event.text === "ooh") &&
      h2Out.texts.some((event) => event.text === "ah"),
  ),
  h2Out,
);
check(
  "HARM3 exports its pitch and lyric without phrases",
  Boolean(
    h3Out &&
      h3Out.notes.some((note) => note.pitch === 71) &&
      h3Out.texts.some((event) => event.text === "hey") &&
      !h3Out.notes.some((note) => note.pitch === 105),
  ),
  h3Out,
);
const vocalScanIn = scanMidiForChart(vocalMidiOut);
const vocalImport = buildChartFromMidi(vocalMidiOut, {
  trackIndexes: vocalScanIn.tracks
    .filter((entry) => entry.importable && entry.total > 0)
    .map((entry) => entry.trackIndex),
});
const importedVocals = vocalImport.chart.tracks.find(
  (t) => t.instrument === "vocals" && t.difficulty === "Expert",
);
const importedHarm1 = vocalImport.chart.tracks.find(
  (t) => t.instrument === "harm1" && t.difficulty === "Expert",
);
const importedHarm2 = vocalImport.chart.tracks.find(
  (t) => t.instrument === "harm2" && t.difficulty === "Expert",
);
const importedHarm3 = vocalImport.chart.tracks.find(
  (t) => t.instrument === "harm3" && t.difficulty === "Expert",
);
check(
  "chart import keeps vocal pitch notes and lyrics",
  Boolean(importedVocals && importedVocals.notes.length === 3 && vocalImport.lyrics === 3),
  { notes: importedVocals?.notes, lyrics: vocalImport.lyrics },
);
check(
  "chart import keeps HARM1-HARM3",
  Boolean(
    importedHarm1 &&
      importedHarm1.notes.length === 3 &&
      importedHarm2 &&
      importedHarm2.notes.length === 2 &&
      importedHarm3 &&
      importedHarm3.notes.length === 1 &&
      importedHarm3.events.some((event) => event.text === "lyric hey"),
  ),
  {
    harm1: importedHarm1?.notes.length,
    harm2: importedHarm2?.notes.length,
    harm3: importedHarm3?.notes.length,
  },
);
const importedHarm1Spans = importedHarm1 ? phraseSpansFromEvents(importedHarm1.events) : [];
check(
  "chart import HARM1 phrases cover HARM2 notes",
  Boolean(
    importedHarm2 &&
      importedHarm2.notes.every((note) =>
        importedHarm1Spans.some((span) => note.tick >= span.start && note.tick <= span.end),
      ),
  ),
  importedHarm1Spans,
);

const scoreVocalNote = (
  step: string,
  octave: number,
  duration: number,
  voice: number,
  type: string,
  lyric?: string,
) =>
  `<note><pitch><step>${step}</step><octave>${octave}</octave></pitch><duration>${duration}</duration><voice>${voice}</voice><type>${type}</type>${
    lyric ? `<lyric number="1"><syllabic>single</syllabic><text>${lyric}</text></lyric>` : ""
  }</note>`;
const vocalScoreXml = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="3.1">
  <work><work-title>Vocal Split</work-title></work>
  <part-list>
    <score-part id="P1"><part-name>Piano</part-name></score-part>
    <score-part id="P2"><part-name>Vocals</part-name></score-part>
  </part-list>
  <part id="P1">
    <measure number="1">
      <attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
      ${scoreVocalNote("C", 4, 1, 1, "quarter")}${scoreVocalNote("E", 4, 1, 1, "quarter")}${scoreVocalNote("G", 4, 2, 1, "half")}
    </measure>
  </part>
  <part id="P2">
    <measure number="1">
      <attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
      ${scoreVocalNote("C", 4, 1, 1, "quarter", "Hel")}${scoreVocalNote("D", 4, 1, 1, "quarter", "lo")}${scoreVocalNote("E", 4, 2, 1, "half", "world")}
      <backup><duration>4</duration></backup>
      ${scoreVocalNote("E", 4, 2, 2, "half", "ooh")}${scoreVocalNote("G", 4, 2, 2, "half", "ah")}
    </measure>
  </part>
</score-partwise>`;
const vocalScoreImport = await readScoreFile(
  new TextEncoder().encode(vocalScoreXml).buffer as ArrayBuffer,
);
const pianoInfo = vocalScoreImport.tracks.find((track) => track.name === "Piano");
const vocalInfos = vocalScoreImport.tracks.filter((track) => track.instrument === "vocals");
check(
  "score Piano track maps to Pro Keys",
  pianoInfo?.instrument === "proKeys" && pianoInfo.notes === 3,
  pianoInfo,
);
check(
  "score splits two vocal voices into separate tracks",
  vocalInfos.length === 2 && vocalInfos.every((track) => track.notes > 0 && track.lyricCount > 0),
  vocalInfos,
);
const scoreHarmony = autoChartTrackSet(
  vocalScoreImport.midi,
  vocalInfos.map((track) => ({ trackIndex: track.index, instrument: "vocals" as const })),
  { resolution: 192 },
);
check(
  "split score vocals become lead, HARM1 and HARM2",
  scoreHarmony.tracks.map((entry) => entry.instrument).join(",") === "vocals,harm1,harm2",
  scoreHarmony.tracks.map((entry) => entry.instrument),
);

console.log("\n[lyric alignment and export offsets]");
const slideLove = splitSlideMarkup("love+$");
check(
  "lyric slide markup reads symbols after +",
  slideLove.slide && slideLove.text === "love$" && splitSlideMarkup("+$").slide && !splitSlideMarkup("in-#$").slide,
  { slideLove, bare: splitSlideMarkup("+$"), plain: splitSlideMarkup("in-#$") },
);
const fallbackAlignMidi: MidiFile = {
  ppq: 480,
  tempos: [{ tick: 0, usPerQuarter: 500000 }],
  timeSigs: [{ tick: 0, numerator: 4, denominator: 4 }],
  tracks: [
    {
      index: 0,
      name: "Vocals",
      programs: new Set(),
      texts: [],
      notes: [
        { startTick: 480, endTick: 720, pitch: 60, velocity: 100, channel: 0 },
        { startTick: 960, endTick: 1200, pitch: 62, velocity: 100, channel: 0 },
      ],
    },
    {
      index: 1,
      name: "Lyrics",
      programs: new Set(),
      texts: [
        { tick: 100, text: "hel-", kind: "lyric" },
        { tick: 1500, text: "lo", kind: "lyric" },
      ],
      notes: [],
    },
  ],
};
const fallbackAlignChart = autoChartMidi(fallbackAlignMidi, {
  ...tabOptions,
  trackIndex: 0,
  instrument: "vocals",
});
check(
  "fallback lyrics snap to the chosen track's notes",
  fallbackAlignChart.events.filter((event) => event.text.startsWith("lyric ")).map((event) => event.tick).join(",") === "192,384" &&
    fallbackAlignChart.events.some((event) => event.text === "phrase_start" && event.tick === 192) &&
    fallbackAlignChart.events.some((event) => event.text === "phrase_end" && event.tick >= 384),
  fallbackAlignChart.events,
);
const overlapMoveMidi: MidiFile = {
  ppq: 480,
  tempos: [{ tick: 0, usPerQuarter: 500000 }],
  timeSigs: [{ tick: 0, numerator: 4, denominator: 4 }],
  tracks: [
    {
      index: 0,
      name: "PART VOCALS",
      programs: new Set(),
      texts: [
        { tick: 0, text: "But", kind: "lyric" },
        { tick: 480, text: "how", kind: "lyric" },
        { tick: 960, text: "am", kind: "lyric" },
      ],
      notes: [
        { startTick: 0, endTick: 480, pitch: 60, velocity: 100, channel: 0 },
        { startTick: 480, endTick: 960, pitch: 64, velocity: 100, channel: 0 },
        { startTick: 480, endTick: 720, pitch: 67, velocity: 100, channel: 0 },
        { startTick: 960, endTick: 1200, pitch: 62, velocity: 100, channel: 0 },
      ],
    },
  ],
};
const overlapMoveSet = autoChartTrackSet(overlapMoveMidi, [{ trackIndex: 0, instrument: "vocals" }], {
  resolution: 192,
});
const moveLeadPart = overlapMoveSet.tracks.find((entry) => entry.instrument === "vocals");
const moveHarm2Part = overlapMoveSet.tracks.find((entry) => entry.instrument === "harm2");
check(
  "moved vocal notes take their words to HARM2",
  Boolean(
    moveLeadPart &&
      moveHarm2Part &&
      moveHarm2Part.notes.length === 1 &&
      moveHarm2Part.notes[0].tick === 192 &&
      moveHarm2Part.events.some((event) => event.text === "lyric how$") &&
      moveLeadPart.events.some((event) => event.text === "lyric how") &&
      moveLeadPart.events.every((event) => !event.text.startsWith("lyric ") || moveLeadPart.notes.some((note) => note.tick === event.tick)),
  ),
  { lead: moveLeadPart, harm2: moveHarm2Part },
);
const distinctHarmMidi: MidiFile = {
  ppq: 480,
  tempos: [{ tick: 0, usPerQuarter: 500000 }],
  timeSigs: [{ tick: 0, numerator: 4, denominator: 4 }],
  tracks: [
    {
      index: 0,
      name: "PART VOCALS",
      programs: new Set(),
      texts: [0, 480, 960, 1440, 1920].map((tick, i) => ({ tick, text: `w${i}`, kind: "lyric" as const })),
      notes: [0, 480, 960, 1440, 1920].map((tick) => ({ startTick: tick, endTick: tick + 240, pitch: 60, velocity: 100, channel: 0 })),
    },
    {
      index: 1,
      name: "HARM1",
      programs: new Set(),
      texts: [0, 480, 960, 1440].map((tick, i) => ({ tick, text: `w${i}`, kind: "lyric" as const })),
      notes: [0, 480, 960, 1440].map((tick) => ({ startTick: tick, endTick: tick + 240, pitch: 62, velocity: 100, channel: 0 })),
    },
  ],
};
const distinctHarmSet = autoChartTrackSet(
  distinctHarmMidi,
  [0, 1].map((trackIndex) => ({ trackIndex, instrument: "vocals" as const })),
  { resolution: 192 },
);
const distinctHarm1 = distinctHarmSet.tracks.find((entry) => entry.instrument === "harm1");
check(
  "distinct HARM1 is kept instead of dropped as a copy",
  Boolean(distinctHarm1 && distinctHarm1.notes.length === 4 && distinctHarm1.notes.every((note) => note.type === 62 - VOCAL_MIN_PITCH)) &&
    !distinctHarmSet.skipped.some((entry) => entry.reason.includes("repeats")),
  { tracks: distinctHarmSet.tracks.map((entry) => entry.instrument), skipped: distinctHarmSet.skipped, harm1: distinctHarm1?.notes },
);
const misalignedVocalChart = createEmptyChart();
misalignedVocalChart.tracks = misalignedVocalChart.tracks.map((track) => ({ ...track, notes: [], events: [] }));
misalignedVocalChart.events = [];
const misalignedTrack = ensureTrack(misalignedVocalChart, "vocals", "Expert");
misalignedTrack.notes = [
  { id: uid(), tick: 0, type: 24, length: 60 },
  { id: uid(), tick: 96, type: 26, length: 60 },
  { id: uid(), tick: 192, type: 28, length: 60 },
];
misalignedVocalChart.events = [
  { id: uid("e"), tick: 0, text: "phrase_start" },
  { id: uid("e"), tick: 10, text: "lyric one" },
  { id: uid("e"), tick: 150, text: "lyric two" },
  { id: uid("e"), tick: 400, text: "lyric three" },
  { id: uid("e"), tick: 420, text: "phrase_end" },
];
const misalignedOut = parseMidi(writeMidi(misalignedVocalChart));
const misalignedOutVox = misalignedOut.tracks.find((track) => track.name === "PART VOCALS");
const misalignedOutNotes = new Set(
  (misalignedOutVox?.notes ?? []).filter((note) => note.pitch !== 105).map((note) => note.startTick),
);
const misalignedOutWords = (misalignedOutVox?.texts ?? []).filter((event) => event.kind === "lyric");
check(
  "export snaps off-note lyrics to vocal note ticks",
  Boolean(misalignedOutVox && misalignedOutWords.length === 3 && misalignedOutWords.every((word) => misalignedOutNotes.has(word.tick))),
  misalignedOutWords.map((word) => `${word.tick}:${word.text}`),
);
const lyricEditChart = createEmptyChart();
lyricEditChart.tracks = lyricEditChart.tracks.map((track) => ({ ...track, notes: [], events: [] }));
lyricEditChart.events = [];
lyricEditChart.tracks.find((track) => track.instrument === "vocals" && track.difficulty === "Expert")!.notes = [
  { id: uid(), tick: 0, type: 24, length: 48 },
  { id: uid(), tick: 48, type: 26, length: 48 },
  { id: uid(), tick: 96, type: 28, length: 48 },
];
addLyricLine(lyricEditChart, 0, "one two three", 144);
const addedLyricTicks = lyricEditChart.events.filter((event) => event.text.startsWith("lyric ")).map((event) => event.tick);
check("added lyric line uses vocal note ticks", addedLyricTicks.join(",") === "0,48,96", addedLyricTicks);
const editedLine = lyricLines(lyricEditChart)[0];
if (editedLine) setLyricLineText(lyricEditChart, editedLine, "a b c");
const editedLyricTicks = lyricEditChart.events.filter((event) => event.text.startsWith("lyric ")).map((event) => event.tick);
check("edited lyric line keeps vocal note ticks", editedLyricTicks.join(",") === "0,48,96", editedLyricTicks);
const offsetIniChart = createEmptyChart();
offsetIniChart.meta.offset = 0.25;
const offsetIni = writeSongIni(offsetIniChart, 120);
check(
  "song.ini writes delay for games",
  /(^|\n)delay = 250(\n|$)/.test(offsetIni) && /(^|\n)offset = 250(\n|$)/.test(offsetIni) && parseSongIni(offsetIni).offsetMs === 250,
  offsetIni,
);
check(
  "song.ini delay reads negative values and falls back to offset",
  parseSongIni("[Song]\ndelay = -120\n").offsetMs === -120 &&
    parseSongIni("[Song]\noffset = 300\n").offsetMs === 300 &&
    parseSongIni("[Song]\ndelay = 200\noffset = 300\n").offsetMs === 200 &&
    parseSongIni("[Song]\ndelay = 0\noffset = 175\n").offsetMs === 175,
);
const backedEvents = buildVocalTrackEvents(
  [
    { id: uid("e"), tick: 0, text: "phrase_start" },
    { id: uid("e"), tick: 0, text: "lyric slave$" },
    { id: uid("e"), tick: 192, text: "lyric two" },
    { id: uid("e"), tick: 384, text: "phrase_end" },
  ],
  [
    { id: uid(), tick: 0, type: 24, length: 96, slide: true },
    { id: uid(), tick: 192, type: 26, length: 96 },
  ],
  { resolution: 192 },
);
const backedChart = createEmptyChart();
backedChart.tracks = backedChart.tracks.map((track) => ({ ...track, notes: [], events: [] }));
backedChart.events = backedEvents;
const backedVox = ensureTrack(backedChart, "vocals", "Expert");
backedVox.notes = [
  { id: uid(), tick: 0, type: 24, length: 96, slide: true },
  { id: uid(), tick: 192, type: 26, length: 96 },
];
const backedOut = parseMidi(writeMidi(backedChart));
const backedOutTexts = (backedOut.tracks.find((track) => track.name === "PART VOCALS")?.texts ?? []).filter((event) => event.kind === "lyric");
check(
  "export puts the slide mark before trailing lyric symbols",
  backedOutTexts.some((event) => event.text === "slave+$"),
  backedOutTexts.map((event) => `${event.tick}:${event.text}`),
);

console.log("\n[audio auto align]");
const alignHits: number[] = [];
{
  let state = 2463534242;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
  let cursor = 0.35;
  while (cursor < 11.2) {
    alignHits.push(cursor);
    cursor += 0.21 + random() * 0.53;
  }
}
const alignBursts = (rate: number, duration: number, hits: number[]) => {
  const samples = new Float32Array(Math.round(duration * rate));
  let state = 12345;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
  const attack = Math.round(0.015 * rate);
  const decay = 0.045 * rate;
  for (const time of hits) {
    const start = Math.round(time * rate);
    for (let i = 0; i < attack + decay * 4; i++) {
      const at = start + i;
      if (at >= samples.length) break;
      const rise = i < attack ? i / attack : 1;
      const fall = Math.exp(-Math.max(0, i - attack) / decay);
      samples[at] += (random() * 2 - 1) * rise * fall * 0.5;
    }
  }
  for (let i = 0; i < samples.length; i++) {
    samples[i] += Math.sin((i / rate) * Math.PI * 2 * 220) * 0.02;
  }
  return samples;
};
const alignAudio = alignBursts(44100, 13, alignHits);
const alignTruth = 0.42;
const aligned = estimateChartOffset(
  alignAudio,
  44100,
  alignHits.map((time) => time - alignTruth),
);
check(
  "auto align finds the audio offset",
  Boolean(aligned) && Math.abs((aligned?.offsetSeconds ?? 9) - alignTruth) < 0.025,
  aligned,
);
check("auto align reports a clear match", Boolean(aligned && offsetMatchIsClear(aligned)), aligned);
const alignAudio48k = alignBursts(48000, 13, alignHits);
const aligned48k = estimateChartOffset(
  alignAudio48k,
  48000,
  alignHits.map((time) => time + 0.87),
);
check(
  "auto align works at 48 kHz for a late chart",
  Boolean(aligned48k) && Math.abs((aligned48k?.offsetSeconds ?? 9) + 0.87) < 0.025,
  aligned48k,
);
const silentAlign = estimateChartOffset(
  new Float32Array(44100 * 6),
  44100,
  alignHits.map((time) => time - 5),
);
check("auto align gives up on silence", silentAlign === null, silentAlign);
check(
  "auto align rejects a weak match",
  Boolean(aligned && !offsetMatchIsClear({ ...aligned, score: 0.01 })),
);
const periodicHop = 256 / 44100;
const periodicHits = Array.from(
  { length: 28 },
  (_, index) => (200 + index * 86) * periodicHop,
);
const periodicAudio = alignBursts(44100, 15.5, periodicHits);
const periodicNotes = Array.from(
  { length: 24 },
  (_, index) => (140 + (index + 1) * 86) * periodicHop,
);
const periodicStay = estimateChartOffset(periodicAudio, 44100, periodicNotes, {
  preferredOffsetSeconds: 60 * periodicHop,
});
check(
  "auto align keeps a periodic match near the current offset",
  Boolean(periodicStay) &&
    Math.abs((periodicStay?.offsetSeconds ?? 9) - 60 * periodicHop) < 0.03,
  periodicStay,
);
const periodicMove = estimateChartOffset(periodicAudio, 44100, periodicNotes, {
  preferredOffsetSeconds: 0,
});
check(
  "auto align resolves a periodic tie toward the current offset",
  Boolean(periodicMove) &&
    Math.abs((periodicMove?.offsetSeconds ?? 9) + 26 * periodicHop) < 0.03,
  periodicMove,
);
const unrelatedHits: number[] = [];
{
  let state = 987654321;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
  let cursor = 0.2;
  while (cursor < 11.4) {
    unrelatedHits.push(cursor);
    cursor += 0.17 + random() * 0.61;
  }
}
const unrelated = estimateChartOffset(
  alignAudio,
  44100,
  unrelatedHits.map((time) => time - 0.1),
);
check(
  "auto align does not call an unrelated pattern clear",
  unrelated === null || !offsetMatchIsClear(unrelated),
  unrelated,
);
const alignSong = createEmptyChart();
alignSong.bpms = [{ tick: 0, bpm: 120 }];
const alignSongTrack = ensureTrack(alignSong, "vocals", "Expert");
for (const hit of alignHits) {
  alignSongTrack.notes.push({
    id: uid(),
    tick: Math.round((hit - alignTruth) * 384),
    type: 24,
    length: 48,
  });
}
const alignedFromChart = estimateChartOffset(
  alignAudio,
  44100,
  noteOnsetTimes(alignSong, "vocals", Timing.fromChart(alignSong)),
);
check(
  "auto align reads the offset from chart notes",
  Boolean(alignedFromChart) &&
    Math.abs((alignedFromChart?.offsetSeconds ?? 9) - alignTruth) < 0.03,
  alignedFromChart,
);
const alignChart = createEmptyChart();
alignChart.bpms = [{ tick: 0, bpm: 120 }];
const alignTiming = Timing.fromChart(alignChart);
const alignVocals = ensureTrack(alignChart, "vocals", "Expert");
alignVocals.notes.push(
  { id: uid(), tick: 0, type: 24, length: 48 },
  { id: uid(), tick: 0, type: 28, length: 48 },
  { id: uid(), tick: 48, type: 26, length: 48 },
  { id: uid(), tick: 96, type: 29, length: 48, slide: true },
  { id: uid(), tick: 144, type: 30, length: 48 },
);
const alignTimes = noteOnsetTimes(alignChart, "vocals", alignTiming);
check(
  "auto align uses one start per chord and skips slide notes",
  alignTimes.length === 3 &&
    alignTimes[0] === 0 &&
    Math.abs(alignTimes[1] - alignTiming.secondsAtTick(48)) < 1e-9 &&
    Math.abs(alignTimes[2] - alignTiming.secondsAtTick(144)) < 1e-9,
  alignTimes,
);
const alignOptionsChart = createEmptyChart();
ensureTrack(alignOptionsChart, "guitar", "Expert").notes.push(
  { id: uid(), tick: 0, type: 0, length: 0 },
  { id: uid(), tick: 96, type: 1, length: 0 },
);
ensureTrack(alignOptionsChart, "guitar", "Hard").notes.push({ id: uid(), tick: 0, type: 0, length: 0 });
ensureTrack(alignOptionsChart, "bass", "Hard").notes.push({ id: uid(), tick: 0, type: 0, length: 0 });
ensureTrack(alignOptionsChart, "proKeys", "Expert").notes.push({ id: uid(), tick: 0, type: 4, length: 0 });
const alignOptions = chartInstrumentsWithNotes(alignOptionsChart);
check(
  "auto align lists the parts that have notes",
  alignOptions.map((option) => `${option.instrument}:${option.noteCount}`).join(",") ===
    "guitar:2,bass:1,proKeys:1",
  alignOptions,
);

if (failures > 0) {
  console.error(`\n${failures} check(s) failed.`);
  throw new Error(`${failures} self-test failure(s)`);
}
console.log("\nAll self-tests passed.\n");

function buildTestMidi(): ArrayBuffer {
  const bytes: number[] = [];
  const u8 = (value: number) => bytes.push(value & 0xff);
  const u16 = (value: number) => {
    u8(value >> 8);
    u8(value);
  };
  const u32 = (value: number) => {
    u8(value >> 24);
    u8(value >> 16);
    u8(value >> 8);
    u8(value);
  };
  const ascii = (text: string) => {
    for (const char of text) u8(char.charCodeAt(0));
  };
  ascii("MThd");
  u32(6);
  u16(0);
  u16(1);
  u16(480);

  const track: number[] = [];
  const t8 = (value: number) => track.push(value & 0xff);
  const tvlq = (value: number) => {
    const buffer = [value & 0x7f];
    let rest = value >> 7;
    while (rest > 0) {
      buffer.unshift((rest & 0x7f) | 0x80);
      rest >>= 7;
    }
    track.push(...buffer);
  };

  tvlq(0);
  t8(0xff);
  t8(0x51);
  t8(3);
  t8(0x07);
  t8(0xa1);
  t8(0x20);

  tvlq(0);
  t8(0xff);
  t8(0x58);
  t8(4);
  t8(4);
  t8(2);
  t8(24);
  t8(8);

  tvlq(0);
  t8(0x90);
  t8(60);
  t8(100);

  tvlq(480);
  t8(0x80);
  t8(60);
  t8(64);

  tvlq(480);
  t8(0x90);
  t8(64);
  t8(100);

  tvlq(480);
  t8(0x80);
  t8(64);
  t8(64);

  tvlq(0);
  t8(0xff);
  t8(0x2f);
  t8(0);

  ascii("MTrk");
  u32(track.length);
  bytes.push(...track);

  return new Uint8Array(bytes).buffer;
}

function buildChartMidi(): ArrayBuffer {
  const bytes: number[] = [];
  const u8 = (value: number) => bytes.push(value & 0xff);
  const u16 = (value: number) => {
    u8(value >> 8);
    u8(value);
  };
  const u32 = (value: number) => {
    u8(value >> 24);
    u8(value >> 16);
    u8(value >> 8);
    u8(value);
  };
  const ascii = (text: string) => {
    for (const char of text) u8(char.charCodeAt(0));
  };
  const vlq = (out: number[], value: number) => {
    const buffer = [value & 0x7f];
    let rest = value >> 7;
    while (rest > 0) {
      buffer.unshift((rest & 0x7f) | 0x80);
      rest >>= 7;
    }
    out.push(...buffer);
  };
  const metaText = (out: number[], delta: number, kind: number, value: string) => {
    vlq(out, delta);
    out.push(0xff, kind, value.length);
    for (const char of value) out.push(char.charCodeAt(0));
  };
  const noteOn = (out: number[], delta: number, pitch: number, velocity = 100) => {
    vlq(out, delta);
    out.push(0x90, pitch, velocity);
  };
  const noteOff = (out: number[], delta: number, pitch: number) => {
    vlq(out, delta);
    out.push(0x80, pitch, 64);
  };
  const endTrack = (out: number[]) => {
    vlq(out, 0);
    out.push(0xff, 0x2f, 0x00);
  };
  const chunk = (events: number[]) => {
    ascii("MTrk");
    u32(events.length);
    bytes.push(...events);
  };

  ascii("MThd");
  u32(6);
  u16(1);
  u16(4);
  u16(480);

  const tempo: number[] = [];
  vlq(tempo, 0);
  tempo.push(0xff, 0x51, 0x03, 0x07, 0xa1, 0x20);
  vlq(tempo, 0);
  tempo.push(0xff, 0x58, 0x04, 4, 2, 24, 8);
  endTrack(tempo);
  chunk(tempo);

  const guitar: number[] = [];
  metaText(guitar, 0, 0x03, "PART GUITAR");
  noteOn(guitar, 0, 96);
  noteOn(guitar, 0, 116);
  noteOff(guitar, 480, 96);
  noteOn(guitar, 0, 97);
  noteOff(guitar, 480, 97);
  noteOff(guitar, 0, 116);
  endTrack(guitar);
  chunk(guitar);

  const vocals: number[] = [];
  metaText(vocals, 0, 0x03, "PART VOCALS");
  noteOn(vocals, 0, 105);
  noteOn(vocals, 0, 60);
  metaText(vocals, 0, 0x05, "Hel-");
  noteOff(vocals, 240, 60);
  noteOn(vocals, 0, 62);
  metaText(vocals, 0, 0x05, "lo ");
  noteOff(vocals, 240, 62);
  noteOff(vocals, 480, 105);
  endTrack(vocals);
  chunk(vocals);

  const events: number[] = [];
  metaText(events, 0, 0x03, "EVENTS");
  metaText(events, 0, 0x01, "section Intro");
  metaText(events, 0, 0x01, "ENHANCED_OPENS");
  endTrack(events);
  chunk(events);

  return new Uint8Array(bytes).buffer;
}
