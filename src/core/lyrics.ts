import { isVocalPartInstrument, sortNotes, uid, type Chart, type ChartEvent } from "./types";

export type PhraseMarker = "start" | "end" | null;

export function phraseMarker(text: string): PhraseMarker {
  if (/^phrase_start\b/i.test(text) || /^phase_start\b/i.test(text)) return "start";
  if (/^phrase_end\b/i.test(text) || /^phase_end\b/i.test(text)) return "end";
  return null;
}

export function isLyricEvent(text: string): boolean {
  return /^lyric\s/i.test(text);
}

export function lyricBody(text: string): string {
  return text.replace(/^lyric\s/i, "");
}

export function isSectionEvent(text: string): boolean {
  return /^section\s+/i.test(text);
}

export function sectionName(text: string): string {
  return text.replace(/^section\s+/i, "");
}

export interface LyricWord {
  id: string;
  tick: number;
  text: string;
}

export interface LyricLine {
  startTick: number;
  endTick: number;
  startId: string | null;
  endId: string | null;
  words: LyricWord[];
}

export function lyricLines(chart: Chart): LyricLine[] {
  return lyricLinesFromEvents(chart.events);
}

export function lyricLinesFromEvents(source: ChartEvent[]): LyricLine[] {
  const events = source
    .filter((event) => phraseMarker(event.text) || isLyricEvent(event.text))
    .sort((a, b) => a.tick - b.tick || chartEventOrder(a) - chartEventOrder(b));

  const lines: LyricLine[] = [];
  let current: LyricLine | null = null;

  const close = (endTick: number) => {
    if (!current) return;
    current.endTick = Math.max(current.startTick, endTick);
    if (current.words.length) lines.push(current);
    current = null;
  };

  for (const event of events) {
    const marker = phraseMarker(event.text);
    if (marker === "start") {
      close(event.tick);
      current = { startTick: event.tick, endTick: event.tick, startId: event.id, endId: null, words: [] };
      continue;
    }
    if (marker === "end") {
      if (current) {
        current.endId = event.id;
        close(event.tick);
      }
      continue;
    }
    if (!current) {
      current = { startTick: event.tick, endTick: event.tick, startId: null, endId: null, words: [] };
    }
    current.words.push({ id: event.id, tick: event.tick, text: lyricBody(event.text) });
  }

  if (current) close(Math.max(current.startTick, ...current.words.map((word) => word.tick)));
  return lines;
}

export function countLyricWordsInEvents(events: ChartEvent[]): number {
  return events.filter((event) => isLyricEvent(event.text)).length;
}

export function sortChartEventList(events: ChartEvent[]): ChartEvent[] {
  return events.sort((a, b) => a.tick - b.tick || chartEventOrder(a) - chartEventOrder(b));
}

export function displayLyricLine(line: LyricLine): string {
  let out = "";
  for (const word of line.words) {
    let text = word.text
      .replace(/\+/g, "")
      .replace(/§/g, " ")
      .replace(/[#^*%$/]/g, "")
      .replace(/_/g, " ");
    if (text.endsWith("-")) {
      out += text.slice(0, -1);
      continue;
    }
    if (text.endsWith("=")) {
      out += `${text.slice(0, -1)}-`;
      continue;
    }
    out += text.endsWith(" ") ? text : `${text} `;
  }
  return out.replace(/\s+/g, " ").trim();
}

export function countLyricWords(chart: Chart): number {
  return chart.events.filter((event) => isLyricEvent(event.text)).length;
}

export function hasLyrics(chart: Chart): boolean {
  return countLyricWords(chart) > 0;
}

export interface LyricLineInput {
  startTick: number;
  endTick: number;
  words: { tick: number; text: string }[];
}

export function writeLyricLines(chart: Chart, lines: LyricLineInput[]): void {
  chart.events = chart.events.filter(
    (event) => !phraseMarker(event.text) && !isLyricEvent(event.text),
  );

  const created: ChartEvent[] = [];
  for (const line of lines) {
    if (!line.words.length) continue;
    created.push({ id: uid("e"), tick: line.startTick, text: "phrase_start" });
    for (const word of line.words) {
      if (!word.text.trim()) continue;
      created.push({ id: uid("e"), tick: Math.max(0, Math.round(word.tick)), text: `lyric ${word.text}` });
    }
    const endTick = Math.max(
      line.endTick,
      ...line.words.map((word) => Math.round(word.tick)),
    );
    created.push({ id: uid("e"), tick: endTick, text: "phrase_end" });
  }

  chart.events.push(...created);
  sortChartEvents(chart);
}

function vocalNoteTicksInRange(chart: Chart, startTick: number, endTick: number): number[] {
  const ticks = new Set<number>();
  for (const track of chart.tracks) {
    if (!isVocalPartInstrument(track.instrument)) continue;
    for (const note of track.notes) {
      const at = Math.round(note.tick);
      if (at >= startTick && at <= endTick) ticks.add(at);
    }
  }
  return [...ticks].sort((a, b) => a - b);
}

export function setLyricLineText(chart: Chart, line: LyricLine, text: string): void {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const spanStart = line.startTick;
  const lastWord = line.words[line.words.length - 1];
  const spanEnd = Math.max(line.endTick, lastWord ? lastWord.tick : spanStart);
  const removed = new Set(line.words.map((word) => word.id));
  chart.events = chart.events.filter((event) => !removed.has(event.id));

  const count = words.length;
  const slotTicks = vocalNoteTicksInRange(chart, spanStart, spanEnd);
  const keepExisting = count === line.words.length && count > 0;
  words.forEach((word, index) => {
    const tick = keepExisting
      ? line.words[index].tick
      : slotTicks.length === count
        ? slotTicks[index]
        : count <= 1
          ? spanStart
          : Math.round(spanStart + ((spanEnd - spanStart) * index) / count);
    const trailing = index === count - 1 ? "" : " ";
    chart.events.push({ id: uid("e"), tick, text: `lyric ${word}${trailing}` });
  });
  sortChartEvents(chart);
}

export function addLyricLine(chart: Chart, tick: number, text: string, lengthTicks: number): void {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return;
  chart.events.push({ id: uid("e"), tick, text: "phrase_start" });
  const slotTicks = vocalNoteTicksInRange(chart, tick, tick + lengthTicks);
  words.forEach((word, index) => {
    const at =
      slotTicks.length === words.length
        ? slotTicks[index]
        : tick + Math.round((lengthTicks * index) / words.length);
    chart.events.push({
      id: uid("e"),
      tick: at,
      text: `lyric ${word}${index === words.length - 1 ? "" : " "}`,
    });
  });
  chart.events.push({ id: uid("e"), tick: tick + lengthTicks, text: "phrase_end" });
  sortChartEvents(chart);
}

export function deleteLyricLine(chart: Chart, line: LyricLine): void {
  const ids = new Set<string>([
    ...line.words.map((word) => word.id),
    ...(line.startId ? [line.startId] : []),
    ...(line.endId ? [line.endId] : []),
  ]);
  chart.events = chart.events.filter((event) => !ids.has(event.id));
}

export function setLyricWord(chart: Chart, wordId: string, text: string): void {
  const event = chart.events.find((candidate) => candidate.id === wordId);
  if (!event) return;
  event.text = `lyric ${text}`;
  sortChartEvents(chart);
}

export function chartEventOrder(event: ChartEvent): number {
  const marker = phraseMarker(event.text);
  if (marker === "end") return 0;
  if (marker === "start") return 1;
  if (isLyricEvent(event.text)) return 2;
  if (isSectionEvent(event.text)) return 3;
  if (/^solo(end)?$/i.test(event.text.trim())) return 4;
  return 5;
}

export function sortChartEvents(chart: Chart): void {
  chart.events.sort((a, b) => a.tick - b.tick || chartEventOrder(a) - chartEventOrder(b));
}

export function sortTrackEvents(events: ChartEvent[]): ChartEvent[] {
  return events.sort((a, b) => a.tick - b.tick);
}

export function sortNotesSafe(chart: Chart): void {
  for (const track of chart.tracks) sortNotes(track.notes);
}
