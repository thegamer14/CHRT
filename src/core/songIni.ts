import { hasLyrics, isLyricEvent } from "./lyrics";
import { DIFFICULTIES, isHarmonyInstrument } from "./types";
import type { Chart, Difficulty, SongMeta } from "./types";

export interface SongIni {
  meta: Partial<SongMeta> & { icon?: string; loadingPhrase?: string };
  offsetMs: number;
  previewStartMs: number;
  songLengthMs: number;
  difficulty: Partial<Record<string, number>>;
  raw: Map<string, string>;
}

export function parseSongIni(text: string): SongIni {
  const raw = new Map<string, string>();
  let section = "";
  for (const rawLine of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith(";") || line.startsWith("//")) continue;
    if (line.startsWith("[") && line.endsWith("]")) {
      section = line.slice(1, -1).trim().toLowerCase();
      continue;
    }
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim().toLowerCase();
    const value = line
      .slice(eq + 1)
      .trim()
      .replace(/^"(.*)"$/, "$1");
    raw.set(section ? `${section}.${key}` : key, value);
    if (!raw.has(key)) raw.set(key, value);
  }

  const get = (key: string): string | undefined => raw.get(`song.${key}`) ?? raw.get(key);
  const num = (key: string, fallback = 0): number => {
    const value = Number.parseFloat(get(key) ?? "");
    return Number.isFinite(value) ? value : fallback;
  };

  const meta: SongIni["meta"] = {
    name: get("name"),
    artist: get("artist"),
    album: get("album"),
    genre: get("genre"),
    year: get("year"),
    charter: get("charter") ?? get("frets"),
    icon: get("icon"),
    loadingPhrase: get("loading_phrase"),
  };

  const difficulty: Partial<Record<string, number>> = {};
  for (const key of ["guitar", "bass", "rhythm", "drums", "keys", "keys_real", "vocals", "vocals_harm"]) {
    const value = get(`diff_${key}`);
    if (value != null) difficulty[key] = Number.parseInt(value, 10);
  }

  const delayValue = get("delay") != null ? Number.parseFloat(get("delay") ?? "") : Number.NaN;

  return {
    meta,
    offsetMs: Number.isFinite(delayValue) && delayValue !== 0 ? delayValue : num("offset", 0),
    previewStartMs: num("preview_start_time", 0),
    songLengthMs: num("song_length", 0),
    difficulty,
    raw,
  };
}

export interface WriteIniOptions {
  chart: Chart;
  songLengthSeconds: number;
}

const DIFF_TIERS: Record<Difficulty, number> = {
  Easy: 0,
  Medium: 1,
  Hard: 2,
  Expert: 3,
};

export function writeSongIni(chart: Chart, songLengthSeconds: number): string {
  const lines: string[] = ["[Song]"];
  const push = (key: string, value: string | number) => lines.push(`${key} = ${value}`);

  push("name", chart.meta.name || "Untitled");
  push("artist", chart.meta.artist);
  push("album", chart.meta.album);
  push("genre", chart.meta.genre);
  push("year", chart.meta.year ? chart.meta.year.replace(/\D/g, "") || chart.meta.year : "");
  push("charter", chart.meta.charter || "CHRT");

  const bestDifficulty = (instrument: string): number => {
    let best = -1;
    for (const difficulty of DIFFICULTIES) {
      const track = chart.tracks.find(
        (t) => t.instrument === instrument && t.difficulty === difficulty,
      );
      if (track && track.notes.length > 0) best = DIFF_TIERS[difficulty];
    }
    return best;
  };

  push("diff_guitar", bestDifficulty("guitar"));
  push("diff_bass", bestDifficulty("bass"));
  push("diff_rhythm", bestDifficulty("rhythm"));
  push("diff_drums", bestDifficulty("drums"));
  push("diff_keys", bestDifficulty("keys"));
  push("diff_keys_real", bestDifficulty("proKeys"));
  push("diff_guitarghl", bestDifficulty("ghlGuitar"));
  push("diff_bassghl", bestDifficulty("ghlBass"));
  push("diff_rhythmghl", bestDifficulty("ghlRhythm"));
  push("diff_vocals", hasLyrics(chart) ? 0 : -1);
  const harmonyCharted = chart.tracks.some(
    (track) =>
      isHarmonyInstrument(track.instrument) &&
      (track.notes.length > 0 || track.events.some((event) => isLyricEvent(event.text))),
  );
  push("diff_vocals_harm", harmonyCharted ? 0 : -1);

  const offsetMs = Math.round(chart.meta.offset * 1000);
  push("delay", offsetMs);
  push("offset", offsetMs);
  push("song_length", Math.round(songLengthSeconds * 1000));
  push("preview_start_time", Math.round(chart.meta.previewStart * 1000));
  push("icon", "guitar");

  return lines.join("\n") + "\n";
}

export const INI_DIFFICULTY_KEYS = DIFF_TIERS;
