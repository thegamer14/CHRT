import JSZip from "jszip";
import { parseChart, writeChart } from "../core/chartIO";
import { parseSongIni, writeSongIni } from "../core/songIni";
import { writeMidi } from "../core/midiWrite";
import type { Chart, InstrumentId } from "../core/types";
import { isDesktop, saveFileNative } from "../desktop";
import { sanitizeChart, withAllTracks } from "./project";

export const AUDIO_EXTENSIONS = ["ogg", "mp3", "wav", "opus", "flac", "m4a"];
export const MIDI_EXTENSIONS = ["mid", "midi"];
export const AUDIO_ACCEPT = ".ogg,.mp3,.wav,.opus,.flac,.m4a,audio/*";
export const SONG_ACCEPT = ".chart,.mid,.midi,.ttml,.xml,.ini,.zip,audio/*";

export interface NamedFile {
  path: string;
  blob: Blob;
}

export interface AudioClip {
  blob: Blob;
  name: string;
}

export interface SongAudio extends AudioClip {
  stems: AudioClip[] | null;
}

export interface ImportedSong {
  chart: Chart;
  warnings: string[];
  audio: SongAudio | null;
  iniText: string | null;
  folderName: string;
  sourceLabel: string;
}

function basename(path: string): string {
  return path.split("/").pop() ?? path;
}

function extension(path: string): string {
  const name = basename(path).toLowerCase();
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot + 1) : "";
}

export function isAudioFile(path: string): boolean {
  return AUDIO_EXTENSIONS.includes(extension(path));
}

export function isMidiFile(path: string): boolean {
  return MIDI_EXTENSIONS.includes(extension(path));
}

export function isTtmlFile(path: string): boolean {
  return /(^|\.)ttml$/i.test(extension(path)) || extension(path) === "xml";
}


export function audioExtension(path: string): string {
  const ext = extension(path);
  return AUDIO_EXTENSIONS.includes(ext) ? ext : "ogg";
}

function mimeFor(path: string): string {
  switch (extension(path)) {
    case "ogg":
      return "audio/ogg";
    case "mp3":
      return "audio/mpeg";
    case "wav":
      return "audio/wav";
    case "opus":
      return "audio/opus";
    case "flac":
      return "audio/flac";
    case "m4a":
      return "audio/mp4";
    default:
      return "application/octet-stream";
  }
}

function depth(path: string): number {
  return path.split("/").filter(Boolean).length;
}

function folderOf(path: string): string | null {
  const parts = path.split("/").filter(Boolean);
  return parts.length > 1 ? parts[0] : null;
}

const STEM_NAMES = [
  "song",
  "guitar",
  "rhythm",
  "bass",
  "keys",
  "drums",
  "drums_1",
  "drums_2",
  "drums_3",
  "drums_4",
  "vocals",
  "vocals_1",
  "vocals_2",
  "crowd",
];
const STEM_NAMES_SET = new Set(STEM_NAMES);
const STEM_EXTENSION_ORDER = ["opus", "ogg", "mp3", "wav", "flac", "m4a"];

function stemName(path: string): string | null {
  const name = basename(path).toLowerCase();
  const ext = extension(path);
  if (!AUDIO_EXTENSIONS.includes(ext)) return null;
  const stem = name.slice(0, name.length - ext.length - 1);
  return STEM_NAMES_SET.has(stem) ? stem : null;
}

function extensionRank(path: string): number {
  const index = STEM_EXTENSION_ORDER.indexOf(extension(path));
  return index < 0 ? STEM_EXTENSION_ORDER.length : index;
}

function pickAudio(files: NamedFile[]): NamedFile | null {
  const audio = files.filter((file) => isAudioFile(file.path));
  if (!audio.length) return null;
  const songAudio = audio.find((file) => /^song\./i.test(basename(file.path)));
  if (songAudio) return songAudio;
  return audio.sort((a, b) => depth(a.path) - depth(b.path))[0];
}

function pickStems(files: NamedFile[]): NamedFile[] | null {
  const groups = new Map<string, Map<string, NamedFile>>();
  for (const file of files) {
    const stem = stemName(file.path);
    if (!stem) continue;
    const parts = file.path.split("/");
    parts.pop();
    const directory = parts.join("/");
    let group = groups.get(directory);
    if (!group) {
      group = new Map();
      groups.set(directory, group);
    }
    const existing = group.get(stem);
    if (!existing || extensionRank(file.path) < extensionRank(existing.path)) {
      group.set(stem, file);
    }
  }
  let best: Map<string, NamedFile> | null = null;
  for (const group of groups.values()) {
    if (group.size < 2) continue;
    if (!best || group.size > best.size) best = group;
  }
  if (!best) return null;
  return STEM_NAMES.filter((name) => best!.has(name)).map((name) => best!.get(name)!);
}

export function pickSongAudio(files: NamedFile[]): SongAudio | null {
  const stems = pickStems(files);
  if (stems) {
    const primary = stems.find((file) => stemName(file.path) === "song") ?? stems[0];
    return {
      blob: primary.blob,
      name: basename(primary.path),
      stems: stems.map((file) => ({ blob: file.blob, name: basename(file.path) })),
    };
  }
  const picked = pickAudio(files);
  return picked ? { blob: picked.blob, name: basename(picked.path), stems: null } : null;
}

export function audioLabel(audio: SongAudio | null): string {
  if (!audio) return "";
  if (audio.stems && audio.stems.length > 1) {
    return `${audio.name} + ${audio.stems.length - 1} stem${audio.stems.length === 2 ? "" : "s"}`;
  }
  return audio.name;
}

export function audioExportName(audio: SongAudio | null): string {
  if (!audio) return "song.ogg";
  if (audio.stems && audio.stems.length > 1) return audio.name;
  return `song.${audioExtension(audio.name)}`;
}

export async function readSongPackageFiles(
  files: NamedFile[],
  fallbackName = "New Song",
): Promise<ImportedSong> {
  const warnings: string[] = [];
  const chartFile =
    files.find((file) => basename(file.path).toLowerCase() === "notes.chart") ??
    files
      .filter((file) => extension(file.path) === "chart")
      .sort((a, b) => depth(a.path) - depth(b.path))[0];

  if (!chartFile) {
    throw new Error("No notes.chart found. Drop a Clone Hero song folder, a zip, or a .chart file.");
  }

  const iniFile = files.find((file) => basename(file.path).toLowerCase() === "song.ini");
  const audio = pickSongAudio(files);

  const parsed = parseChart(await chartFile.blob.text());
  warnings.push(...parsed.warnings);
  let chart = withAllTracks(sanitizeChart(parsed.chart));
  let iniText: string | null = null;
  if (iniFile) {
    iniText = await iniFile.blob.text();
    chart = applyIni(chart, iniText);
  }

  return {
    chart,
    warnings,
    audio,
    iniText,
    folderName: folderOf(chartFile.path) ?? sanitizeFolderName(fallbackName),
    sourceLabel: basename(chartFile.path),
  };
}

export function applyIni(chart: Chart, iniText: string): Chart {
  const ini = parseSongIni(iniText);
  const meta = ini.meta;
  chart.meta.name = meta.name || chart.meta.name;
  chart.meta.artist = meta.artist || chart.meta.artist;
  chart.meta.album = meta.album || chart.meta.album;
  chart.meta.genre = meta.genre || chart.meta.genre;
  chart.meta.year = meta.year || chart.meta.year;
  chart.meta.charter = meta.charter || chart.meta.charter;
  const hasDelay = ini.raw.has("song.delay") || ini.raw.has("delay");
  const hasOffset = ini.raw.has("song.offset") || ini.raw.has("offset");
  if ((hasDelay && ini.offsetMs !== 0) || (!hasDelay && hasOffset)) {
    chart.meta.offset = ini.offsetMs / 1000;
  }
  if (ini.raw.has("song.preview_start_time") || ini.raw.has("preview_start_time")) {
    chart.meta.previewStart = ini.previewStartMs / 1000;
  }
  return chart;
}

export async function readSongZip(file: File): Promise<ImportedSong> {
  const files = await collectZipFiles(file);
  return readSongPackageFiles(files, file.name.replace(/\.zip$/i, ""));
}

export async function collectZipFiles(file: File): Promise<NamedFile[]> {
  const zip = await JSZip.loadAsync(file);
  const files: NamedFile[] = [];
  const entries = Object.values(zip.files);
  for (const entry of entries) {
    if (entry.dir) continue;
    if (/\.(png|jpg|jpeg|bmp|gif|txt|mid|midi|ini|chart|ttml|xml|ogg|mp3|wav|opus|flac|m4a)$/i.test(entry.name)) {
      const blob = await entry.async("blob");
      files.push({
        path: entry.name,
        blob: new Blob([blob], { type: mimeFor(entry.name) }),
      });
    }
  }
  return files;
}

export function filesToNamedFiles(files: FileList | File[]): NamedFile[] {
  return Array.from(files).map((file) => ({
    path:
      (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name,
    blob: file,
  }));
}

interface DropEntry {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  file(callback: (file: File) => void, error: (error: unknown) => void): void;
  createReader(): {
    readEntries(callback: (entries: DropEntry[]) => void, error?: (error: unknown) => void): void;
  };
}

export async function namedFilesFromDataTransfer(dataTransfer: DataTransfer): Promise<NamedFile[]> {
  const items = Array.from(dataTransfer.items ?? []);
  const entries = items
    .map(
      (item) =>
        (
          item as unknown as { webkitGetAsEntry?: () => DropEntry | null }
        ).webkitGetAsEntry?.() ?? null,
    )
    .filter((entry): entry is DropEntry => entry !== null);

  if (!entries.length) return filesToNamedFiles(dataTransfer.files);

  const out: NamedFile[] = [];
  const readAll = (reader: ReturnType<DropEntry["createReader"]>): Promise<DropEntry[]> =>
    new Promise((resolve) => {
      const collected: DropEntry[] = [];
      const read = () =>
        reader.readEntries((batch) => {
          if (!batch.length) resolve(collected);
          else {
            collected.push(...batch);
            read();
          }
        });
      read();
    });

  const walk = async (entry: DropEntry, prefix: string): Promise<void> => {
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) => entry.file(resolve, reject));
      out.push({ path: prefix ? `${prefix}/${file.name}` : file.name, blob: file });
      return;
    }
    if (entry.isDirectory) {
      const children = await readAll(entry.createReader());
      const next = prefix ? `${prefix}/${entry.name}` : entry.name;
      for (const child of children) await walk(child, next);
    }
  };

  for (const entry of entries) await walk(entry, "");
  return out.length ? out : filesToNamedFiles(dataTransfer.files);
}

export function sanitizeFolderName(name: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return cleaned || "New Song";
}

export interface ExportOptions {
  chart: Chart;
  folderName: string;
  audio: SongAudio | null;
  songLengthSeconds: number;
  includeMidi?: boolean;
  cover?: { blob: Blob; name: string } | null;
}

export function buildChartFile(chart: Chart, audioName = "song.ogg"): string {
  return writeChart(chart, { musicFile: audioName });
}

export function filterChartInstruments(chart: Chart, instruments: InstrumentId[]): Chart {
  const keep = new Set(instruments);
  return { ...chart, tracks: chart.tracks.filter((track) => keep.has(track.instrument)) };
}

export function buildIniFile(chart: Chart, songLengthSeconds: number): string {
  return writeSongIni(chart, songLengthSeconds);
}

export async function buildSongZip(options: ExportOptions): Promise<Blob> {
  const folder = sanitizeFolderName(options.folderName);
  const zip = new JSZip();
  const root = zip.folder(folder);
  if (!root) throw new Error("Could not create the zip archive.");

  const audioName = audioExportName(options.audio);
  root.file("notes.chart", buildChartFile(options.chart, audioName));
  root.file("song.ini", buildIniFile(options.chart, options.songLengthSeconds));
  if (options.includeMidi) {
    root.file("notes.mid", writeMidi(options.chart));
  }
  if (options.cover) {
    root.file("album.png", await options.cover.blob.arrayBuffer());
  }
  if (options.audio) {
    if (options.audio.stems && options.audio.stems.length > 1) {
      for (const stem of options.audio.stems) {
        root.file(stem.name, await stem.blob.arrayBuffer());
      }
    } else {
      root.file(audioName, await options.audio.blob.arrayBuffer());
    }
  }
  return zip.generateAsync({ type: "blob", compression: "DEFLATE", compressionOptions: { level: 6 } });
}

export async function downloadBlob(filename: string, blob: Blob): Promise<string | null> {
  if (isDesktop()) {
    try {
      const path = await saveFileNative(filename, blob);
      if (path) return path;
      return null;
    } catch (error) {
      console.error("Native save failed; falling back to a browser download.", error);
    }
  }
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  return null;
}

export function downloadText(filename: string, text: string): Promise<string | null> {
  return downloadBlob(filename, new Blob([text], { type: "text/plain;charset=utf-8" }));
}
