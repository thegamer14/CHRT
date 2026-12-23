import { normalizeBpms, normalizeTimeSigs } from "../core/timing";
import {
  INSTRUMENT_ORDER,
  difficultiesFor,
  emptyTrack,
  sortNotes,
  uid,
  type Chart,
  type Difficulty,
  type InstrumentId,
  type SongMeta,
} from "../core/types";

export const PROJECT_FORMAT = "chrt-project";
export const PROJECT_VERSION = 1;

export interface ProjectData {
  format: string;
  version: number;
  savedAt: string;
  audioName?: string;
  chart: Chart;
}

function normalizeStarPowerSkips(input: unknown): { tick: number; length: number }[] | undefined {
  if (!Array.isArray(input)) return undefined;
  const ranges = input
    .filter(
      (range) =>
        range &&
        Number.isFinite(range.tick) &&
        Number.isFinite(range.length) &&
        range.length > 0,
    )
    .map((range) => ({
      tick: Math.max(0, Math.round(range.tick)),
      length: Math.max(1, Math.round(range.length)),
    }));
  return ranges.length ? ranges : undefined;
}

export function serializeProject(chart: Chart, audioName?: string): string {
  const data: ProjectData = {
    format: PROJECT_FORMAT,
    version: PROJECT_VERSION,
    savedAt: new Date().toISOString(),
    audioName,
    chart,
  };
  return JSON.stringify(data);
}

export function sanitizeChart(input: unknown): Chart {
  const source = (input ?? {}) as Partial<Chart>;
  const meta = (source.meta ?? {}) as Partial<SongMeta>;
  const chart: Chart = {
    meta: {
      name: meta.name ?? "Untitled",
      artist: meta.artist ?? "",
      album: meta.album ?? "",
      genre: meta.genre ?? "",
      year: meta.year ?? "",
      charter: meta.charter ?? "",
      offset: Number.isFinite(meta.offset) ? Number(meta.offset) : 0,
      previewStart: Number.isFinite(meta.previewStart) ? Number(meta.previewStart) : 0,
      previewEnd: Number.isFinite(meta.previewEnd) ? Number(meta.previewEnd) : 0,
    },
    resolution: Number.isFinite(source.resolution) && Number(source.resolution) > 0
      ? Number(source.resolution)
      : 192,
    bpms: normalizeBpms(Array.isArray(source.bpms) ? source.bpms : []),
    timeSigs: normalizeTimeSigs(Array.isArray(source.timeSigs) ? source.timeSigs : []),
    events: Array.isArray(source.events)
              ? source.events
          .filter((event) => event && Number.isFinite(event.tick))
          .map((event) => ({ id: uid("e"), tick: event.tick, text: event.text ?? "" }))
      : [],
    tracks: [],
  };

  const incoming = Array.isArray(source.tracks) ? source.tracks : [];
  for (const instrument of INSTRUMENT_ORDER) {
    for (const difficulty of difficultiesFor(instrument)) {
      const match = incoming.find(
        (track) =>
          track &&
          track.instrument === instrument &&
          track.difficulty === difficulty,
      );
      if (!match) continue;
      const notes = Array.isArray(match.notes)
        ? match.notes
            .filter((note) => note && Number.isFinite(note.tick) && Number.isFinite(note.type))
            .map((note) => ({
              id: uid(),
              tick: Math.max(0, Math.round(note.tick)),
              type: Math.round(note.type),
              length: Math.max(0, Math.round(note.length ?? 0)),
              force: note.force === "hopo" || note.force === "tap" ? note.force : undefined,
              cymbal: note.cymbal === true ? true : note.cymbal === false ? false : undefined,
              doubleKick: note.doubleKick ? true : undefined,
              dynamic:
                note.dynamic === "accent" || note.dynamic === "ghost" ? note.dynamic : undefined,
              slide: note.slide ? true : undefined,
            }))
        : [];
      chart.tracks.push({
        instrument: instrument as InstrumentId,
        difficulty: difficulty as Difficulty,
        notes: sortNotes(notes),
        phrases: Array.isArray(match.phrases)
          ? match.phrases.map((phrase) => ({
              id: uid("p"),
              tick: Math.max(0, Math.round(phrase.tick ?? 0)),
              length: Math.max(0, Math.round(phrase.length ?? 0)),
              kind: phrase.kind ?? "starpower",
              auto: phrase.auto ? true : undefined,
            }))
          : [],
        starPowerSkips: normalizeStarPowerSkips(match.starPowerSkips),
        events: Array.isArray(match.events)
          ? match.events.map((event) => ({
              id: uid("e"),
              tick: Math.max(0, Math.round(event.tick ?? 0)),
              text: event.text ?? "",
            }))
          : [],
      });
    }
  }

  chart.events.sort((a, b) => a.tick - b.tick);
  return chart;
}

export function parseProject(text: string): { chart: Chart; audioName?: string } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("That project file isn't valid JSON.");
  }
  const project = data as Partial<ProjectData>;
  if (project.format !== PROJECT_FORMAT) {
    throw new Error("That isn't a CHRT project file.");
  }
  if (!project.chart) throw new Error("Project file is missing chart data.");
  return { chart: sanitizeChart(project.chart), audioName: project.audioName };
}

const AUTOSAVE_KEY = "chrt:autosave:v1";

export function saveAutosave(chart: Chart, audioName?: string): void {
  try {
    localStorage.setItem(AUTOSAVE_KEY, serializeProject(chart, audioName));
  } catch {
  }
}

export function loadAutosave(): { chart: Chart; audioName?: string; savedAt?: string } | null {
  try {
    const raw = localStorage.getItem(AUTOSAVE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ProjectData;
    if (parsed.format !== PROJECT_FORMAT || !parsed.chart) return null;
    return {
      chart: sanitizeChart(parsed.chart),
      audioName: parsed.audioName,
      savedAt: parsed.savedAt,
    };
  } catch {
    return null;
  }
}

export function clearAutosave(): void {
  try {
    localStorage.removeItem(AUTOSAVE_KEY);
  } catch {
  }
}

export function withAllTracks(chart: Chart): Chart {
  for (const instrument of INSTRUMENT_ORDER) {
    for (const difficulty of difficultiesFor(instrument)) {
      if (!chart.tracks.some((t) => t.instrument === instrument && t.difficulty === difficulty)) {
        chart.tracks.push(emptyTrack(instrument, difficulty));
      }
    }
  }
  return chart;
}
