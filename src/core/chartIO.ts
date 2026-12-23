import {
  DIFFICULTIES,
  INSTRUMENTS,
  INSTRUMENT_ORDER,
  sortNotes,
  uid,
  type Chart,
  type ChartEvent,
  type Difficulty,
  type InstrumentId,
  type Note,
  type Phrase,
  type Track,
} from "./types";
import { PHRASE_BY_ID, PHRASE_ID_BY_KIND } from "./chartConstants";
import { chartEventOrder, isLyricEvent } from "./lyrics";
import { normalizeBpms, normalizeTimeSigs } from "./timing";

export interface ImportResult {
  chart: Chart;
  warnings: string[];
}

interface RawSection {
  name: string;
  lines: string[];
}

function splitSections(text: string): RawSection[] {
  const sections: RawSection[] = [];
  let current: RawSection | null = null;
  for (const rawLine of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("//") || line.startsWith(";")) continue;
    if (!current) {
      const header = /^\[([^\]]+)\]\s*\{?\s*$/.exec(line);
      if (header) {
        current = { name: header[1].trim(), lines: [] };
        sections.push(current);
      }
      continue;
    }
    if (line === "}" || line.startsWith("}")) {
      current = null;
      continue;
    }
    if (line === "{" || line === "{}") continue;
    current.lines.push(line);
  }
  return sections;
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
  return trimmed;
}

function quote(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function toInt(value: string | undefined, fallback = 0): number {
  if (!value) return fallback;
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

function toFloat(value: string | undefined, fallback = 0): number {
  if (!value) return fallback;
  const n = Number.parseFloat(value);
  return Number.isFinite(n) ? n : fallback;
}

const TRACK_SUFFIXES: Record<string, InstrumentId> = {
  single: "guitar",
  doublebass: "bass",
  singlebass: "bass",
  doublerhythm: "rhythm",
  keyboard: "keys",
  ghlguitar: "ghlGuitar",
  ghlbass: "ghlBass",
  ghlrhythm: "ghlRhythm",
  drums: "drums",
};

function parseTrackName(name: string): { instrument: InstrumentId; difficulty: Difficulty } | null {
  const match = /^(Easy|Medium|Hard|Expert)([A-Za-z0-9_]+)$/.exec(name);
  if (!match) return null;
  const difficulty = match[1] as Difficulty;
  const instrument = TRACK_SUFFIXES[match[2].toLowerCase()];
  if (!instrument) return null;
  return { instrument, difficulty };
}

function isUnsupportedTrackSection(name: string): boolean {
  return /^(Easy|Medium|Hard|Expert)(DoubleGuitar|Elite|Coop|GHLCoop|GHLKeys|Vocals)/i.test(name);
}

function parseNoteEntry(value: string): { type: number; length: number } | null {
  const parts = value.trim().split(/\s+/);
  if (parts.length < 2) return null;
  return { type: toInt(parts[1], -1), length: Math.max(0, toInt(parts[2], 0)) };
}

function parseEventEntry(value: string): string {
  return unquote(value.replace(/^E\s*/i, ""));
}

export function parseChart(text: string): ImportResult {
  const warnings: string[] = [];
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
    resolution: 192,
    bpms: [],
    timeSigs: [],
    events: [],
    tracks: [],
  };

  const sections = splitSections(text);
  if (sections.length === 0) throw new Error("No sections found — is this a .chart file?");

  const dropped = new Map<number, number>();
  let droppedAccents = 0;
  const unsupportedSections = new Set<string>();

  for (const section of sections) {
    const lower = section.name.toLowerCase();

    if (lower === "song") {
      for (const line of section.lines) {
        const eq = line.indexOf("=");
        if (eq < 0) continue;
        const key = line.slice(0, eq).trim().toLowerCase();
        const value = unquote(line.slice(eq + 1));
        switch (key) {
          case "name":
            chart.meta.name = value;
            break;
          case "artist":
            chart.meta.artist = value;
            break;
          case "album":
            chart.meta.album = value;
            break;
          case "genre":
            chart.meta.genre = value;
            break;
          case "year":
            chart.meta.year = value.replace(/^[,\s]+/, "");
            break;
          case "charter":
          case "frets":
            chart.meta.charter = value;
            break;
          case "offset":
            chart.meta.offset = toFloat(value, 0);
            break;
          case "previewstart":
            chart.meta.previewStart = toFloat(value, 0);
            break;
          case "previewend":
            chart.meta.previewEnd = toFloat(value, 0);
            break;
          case "resolution": {
            const res = toInt(value, 192);
            chart.resolution = res > 0 ? res : 192;
            break;
          }
          default:
            break;
        }
      }
      continue;
    }

    if (lower === "synctrack") {
      for (const line of section.lines) {
        const match = /^(-?\d+)\s*=\s*(.+)$/.exec(line);
        if (!match) continue;
        const tick = Math.max(0, toInt(match[1], 0));
        const parts = match[2].trim().split(/\s+/);
        const kind = parts[0].toUpperCase();
        if (kind === "B") {
          const raw = toFloat(parts[1], 120000);
          const bpm = raw > 1000 ? raw / 1000 : raw;
          if (bpm > 0) chart.bpms.push({ tick, bpm });
        } else if (kind === "TS") {
          const numerator = Math.max(1, toInt(parts[1], 4));
          let denominator = 4;
          if (parts[2] != null) {
            const raw = toInt(parts[2], 2);
            denominator = raw > 6 ? raw : 2 ** Math.max(0, raw);
          }
          chart.timeSigs.push({ tick, numerator, denominator });
        }
      }
      continue;
    }

    if (lower === "events") {
      for (const line of section.lines) {
        const match = /^(\d+)\s*=\s*(.+)$/.exec(line);
        if (!match) continue;
        const value = match[2].trim();
        if (!/^E\b/i.test(value)) continue;
        const text = parseEventEntry(value);
        chart.events.push({
          id: uid("e"),
          tick: toInt(match[1], 0),
          text: /^phase_/i.test(text) ? text.replace(/^phase_/i, "phrase_") : text,
        });
      }
      continue;
    }

    const trackInfo = parseTrackName(section.name);
    if (!trackInfo) {
      if (isUnsupportedTrackSection(section.name)) unsupportedSections.add(section.name);
      continue;
    }

    const instrument = INSTRUMENTS[trackInfo.instrument];
    const notes: Note[] = [];
    const phrases: Phrase[] = [];
    const events: ChartEvent[] = [];
    const modifiers = new Map<number, "hopo" | "tap">();
    const dynamics = new Map<string, "accent" | "ghost">();

    for (const line of section.lines) {
      const match = /^(\d+)\s*=\s*(.+)$/.exec(line);
      if (!match) continue;
      const tick = toInt(match[1], 0);
      const value = match[2].trim();
      const kind = value[0]?.toUpperCase();

      if (kind === "N") {
        const entry = parseNoteEntry(value);
        if (!entry) continue;
        const type = entry.type;

        if (instrument.id === "drums") {
          if (type >= 34 && type <= 38) {
            dynamics.set(`${tick}:${type === 38 ? 4 : type - 33}`, "accent");
            continue;
          }
          if (type >= 40 && type <= 44) {
            dynamics.set(`${tick}:${type === 44 ? 4 : type - 39}`, "ghost");
            continue;
          }
          if (type >= 64 && type <= 68) {
            const base = type - 64;
            if (base >= 2) {
              notes.push({
                id: uid(),
                tick,
                type: base,
                length: entry.length,
                cymbal: true,
              });
            } else {
              dropped.set(type, (dropped.get(type) ?? 0) + 1);
            }
            continue;
          }
          if (type === 32) {
            notes.push({ id: uid(), tick, type: 0, length: 0, doubleKick: true });
            continue;
          }
          if (type >= 33 && type <= 44) {
            droppedAccents += 1;
            continue;
          }
          if (type === 5) {
            notes.push({ id: uid(), tick, type: 4, length: entry.length, cymbal: false });
            continue;
          }
          if (type > 4) {
            dropped.set(type, (dropped.get(type) ?? 0) + 1);
            continue;
          }
          notes.push({
            id: uid(),
            tick,
            type,
            length: entry.length,
            ...(type >= 2 ? { cymbal: false } : {}),
          });
          continue;
        }

        if (type === 5 || type === 6) {
          modifiers.set(tick, type === 5 ? "hopo" : "tap");
          continue;
        }

        if (type > 7 && !(type === 8 && instrument.id.startsWith("ghl"))) {
          dropped.set(type, (dropped.get(type) ?? 0) + 1);
          continue;
        }
        notes.push({ id: uid(), tick, type, length: entry.length });
      } else if (kind === "S") {
        const entry = parseNoteEntry(value);
        if (!entry) continue;
        const phraseKind = PHRASE_BY_ID[entry.type];
        if (!phraseKind) {
          dropped.set(1000 + entry.type, (dropped.get(1000 + entry.type) ?? 0) + 1);
          continue;
        }
        phrases.push({
          id: uid("p"),
          tick,
          length: entry.length,
          kind: phraseKind,
        });
      } else if (kind === "E") {
        events.push({ id: uid("e"), tick, text: parseEventEntry(value) });
      }
    }

    for (const note of notes) {
      const force = modifiers.get(note.tick);
      if (force) note.force = force;
      const dynamic = dynamics.get(`${note.tick}:${note.type}`);
      if (dynamic) note.dynamic = dynamic;
    }

    const existing = chart.tracks.find(
      (t) => t.instrument === trackInfo.instrument && t.difficulty === trackInfo.difficulty,
    );
    if (existing) {
      existing.notes.push(...notes);
      existing.phrases.push(...phrases);
      existing.events.push(...events);
    } else {
      chart.tracks.push({
        instrument: trackInfo.instrument,
        difficulty: trackInfo.difficulty,
        notes,
        phrases,
        events,
      });
    }
  }

  chart.resolution = chart.resolution > 0 ? chart.resolution : 192;
  chart.bpms = normalizeBpms(chart.bpms.length ? chart.bpms : [{ tick: 0, bpm: 120 }]);
  chart.timeSigs = normalizeTimeSigs(
    chart.timeSigs.length ? chart.timeSigs : [{ tick: 0, numerator: 4, denominator: 4 }],
  );
  chart.events = sortByTick(chart.events);
  for (const track of chart.tracks) {
    sortNotes(track.notes);
    track.phrases = sortByTick(track.phrases);
    track.events = sortByTick(track.events);
  }

  if (unsupportedSections.size) {
    warnings.push(
      `Unsupported instrument tracks were skipped: ${[...unsupportedSections].sort().join(", ")}.`,
    );
  }
  if (droppedAccents) {
    warnings.push(`Dropped ${droppedAccents} drum accent/ghost note(s) (not supported yet).`);
  }
  if (dropped.size) {
    const types = [...dropped.keys()].sort((a, b) => a - b);
    warnings.push(`Dropped notes with unsupported types: ${types.join(", ")}.`);
  }

  return { chart, warnings };
}

function sortByTick<T extends { tick: number }>(items: T[]): T[] {
  return items.sort((a, b) => a.tick - b.tick);
}

export interface WriteOptions {
  musicFile?: string;
}

export function writeChart(chart: Chart, options: WriteOptions = {}): string {
  const out: string[] = [];
  const push = (...lines: string[]) => out.push(...lines);

  push("[Song]", "{");
  push(`Name = ${quote(chart.meta.name || "Untitled")}`);
  push(`Artist = ${quote(chart.meta.artist)}`);
  push(`Album = ${quote(chart.meta.album)}`);
  push(`Genre = ${quote(chart.meta.genre || "Rock")}`);
  push(`Year = ${quote(chart.meta.year)}`);
  push(`Charter = ${quote(chart.meta.charter || "CHRT")}`);
  push(`Resolution = ${chart.resolution}`);
  push("Difficulty = 0");
  push(`Offset = ${round3(chart.meta.offset)}`);
  push(`PreviewStart = ${round3(chart.meta.previewStart)}`);
  push(`PreviewEnd = ${round3(chart.meta.previewEnd)}`);
  push(`MusicStream = ${quote(options.musicFile ?? "song.ogg")}`);
  push("}");

  const syncLines: { tick: number; order: number; text: string }[] = [];
  for (const sig of normalizeTimeSigs(chart.timeSigs)) {
    const exp = Math.round(Math.log2(sig.denominator));
    const suffix = sig.denominator === 4 ? "" : ` ${exp}`;
    syncLines.push({ tick: sig.tick, order: 0, text: `${sig.tick} = TS ${sig.numerator}${suffix}` });
  }
  for (const bpm of normalizeBpms(chart.bpms)) {
    const value = Math.round(bpm.bpm * 1000);
    syncLines.push({ tick: bpm.tick, order: 1, text: `${bpm.tick} = B ${value}` });
  }
  push("[SyncTrack]", "{");
  for (const line of sortTickLines(syncLines)) push(line.text);
  push("}");

  const slideTicks = new Set<number>();
  const leadVocals = chart.tracks.find(
    (track) => track.instrument === "vocals" && track.difficulty === "Expert",
  );
  if (leadVocals) {
    for (const note of leadVocals.notes) {
      if (note.slide) slideTicks.add(Math.max(0, Math.round(note.tick)));
    }
  }
  const seenSlides = new Set<number>();
  const eventLines: { tick: number; order: number; text: string }[] = [];
  for (const event of [...chart.events].sort(
    (a, b) => a.tick - b.tick || chartEventOrder(a) - chartEventOrder(b),
  )) {
    let text = event.text;
    if (slideTicks.has(event.tick) && isLyricEvent(text)) {
      const body = text.replace(/^lyric\s/i, "");
      const trimmed = body.replace(/\s+$/, "");
      if (!trimmed.endsWith("+")) text = `lyric ${trimmed}+${body.slice(trimmed.length)}`;
      seenSlides.add(event.tick);
    }
    eventLines.push({ tick: event.tick, order: chartEventOrder(event), text });
  }
  for (const tick of slideTicks) {
    if (!seenSlides.has(tick)) eventLines.push({ tick, order: 2, text: "lyric +" });
  }
  eventLines.sort((a, b) => a.tick - b.tick || a.order - b.order);
  push("[Events]", "{");
  for (const line of eventLines) push(`${line.tick} = E ${quote(line.text)}`);
  push("}");

  for (const instrument of INSTRUMENT_ORDER) {
    if (!INSTRUMENTS[instrument].section) continue;
    for (const difficulty of DIFFICULTIES) {
      const track = chart.tracks.find(
        (t) => t.instrument === instrument && t.difficulty === difficulty,
      );
      if (!track || (!track.notes.length && !track.phrases.length && !track.events.length)) {
        continue;
      }
      push(`[${difficulty}${INSTRUMENTS[instrument].section}]`, "{");
      push(...serializeTrack(track));
      push("}");
    }
  }

  return out.join("\n") + "\n";
}

function serializeTrack(track: Track): string[] {
  const instrument = INSTRUMENTS[track.instrument];
  const lines: { tick: number; order: number; type: number; text: string }[] = [];

  for (const note of track.notes) {
    if (note.type < 0) continue;
    if (note.doubleKick) {
      lines.push({ tick: note.tick, order: 0, type: 32, text: `${note.tick} = N 32 0` });
      continue;
    }
    const isCymbalLane = note.type >= 2 && note.type <= 4;
    const type = note.cymbal && instrument.id === "drums" && isCymbalLane ? note.type + 64 : note.type;
    lines.push({
      tick: note.tick,
      order: 0,
      type,
      text: `${note.tick} = N ${type} ${Math.max(0, Math.round(note.length))}`,
    });
  }

  const flags = new Map<number, { hopo: boolean; tap: boolean }>();
  for (const note of instrument.id === "drums" ? [] : track.notes) {
    if (!note.force) continue;
    const entry = flags.get(note.tick) ?? { hopo: false, tap: false };
    if (note.force === "hopo") entry.hopo = true;
    else entry.tap = true;
    flags.set(note.tick, entry);
  }
  for (const [tick, entry] of flags) {
    if (entry.hopo) lines.push({ tick, order: 1, type: 5, text: `${tick} = N 5 0` });
    if (entry.tap) lines.push({ tick, order: 1, type: 6, text: `${tick} = N 6 0` });
  }

  for (const phrase of track.phrases) {
    const id = PHRASE_ID_BY_KIND[phrase.kind];
    lines.push({
      tick: phrase.tick,
      order: 2,
      type: id,
      text: `${phrase.tick} = S ${id} ${Math.max(0, Math.round(phrase.length))}`,
    });
  }

  if (instrument.id === "drums") {
    for (const note of track.notes) {
      if (!note.dynamic || note.type < 1 || note.type > 4) continue;
      const type = note.dynamic === "accent" ? 33 + note.type : 39 + note.type;
      lines.push({ tick: note.tick, order: 1, type, text: `${note.tick} = N ${type} 0` });
    }
  }

  for (const event of sortByTick([...track.events])) {
    const text = event.text.trim().replace(/\s+/g, "_");
    if (!text) continue;
    lines.push({ tick: event.tick, order: 3, type: 0, text: `${event.tick} = E ${text}` });
  }

  lines.sort((a, b) => a.tick - b.tick || a.order - b.order || a.type - b.type);
  return lines.map((line) => line.text);
}

function sortTickLines(lines: { tick: number; order: number; text: string }[]): typeof lines {
  return lines.sort((a, b) => a.tick - b.tick || a.order - b.order);
}

function round3(value: number): string {
  if (!Number.isFinite(value)) return "0";
  return (Math.round(value * 1000) / 1000).toFixed(3);
}
