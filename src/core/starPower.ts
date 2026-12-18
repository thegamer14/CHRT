import type { Note, Phrase } from "./types";
import type { Timing } from "./timing";

export interface StarPowerSuggestion {
  tick: number;
  length: number;
  notes: number;
}

export interface StarPowerOptions {
  phraseMeasures?: number;
  spacingMeasures?: number;
  maxFraction?: number;
  avoid?: { tick: number; length: number }[];
}

export interface StarPowerCapacity {
  limit: number;
  used: number;
  remaining: number;
}

function phraseMeasuresOf(options: StarPowerOptions): number {
  return Math.max(1, options.phraseMeasures ?? 2);
}

function isReplaceable(phrase: Phrase): boolean {
  return phrase.kind === "starpower" && phrase.auto === true;
}

function manualStarPower(phrases: Phrase[]): Phrase[] {
  return phrases.filter((phrase) => phrase.kind === "starpower" && !isReplaceable(phrase));
}

export function starPowerCapacity(
  notes: Note[],
  timing: Timing,
  existing: Phrase[] = [],
  options: StarPowerOptions = {},
): StarPowerCapacity | null {
  if (notes.length < 8) return null;

  const phraseMeasures = phraseMeasuresOf(options);
  const maxFraction = options.maxFraction ?? 0.12;
  const sorted = [...notes].sort((a, b) => a.tick - b.tick);
  const lastTick = sorted[sorted.length - 1].tick + sorted[sorted.length - 1].length;
  const measures = timing.measures(0, lastTick + 1);
  if (measures.length < phraseMeasures + 2) return null;

  const limit = Math.max(1, Math.floor((measures.length * maxFraction) / phraseMeasures));
  const used = manualStarPower(existing).length;
  return { limit, used, remaining: Math.max(0, limit - used) };
}

export function suggestStarPower(
  notes: Note[],
  timing: Timing,
  existing: Phrase[] = [],
  options: StarPowerOptions = {},
): StarPowerSuggestion[] {
  const phraseMeasures = phraseMeasuresOf(options);
  const spacingMeasures = Math.max(phraseMeasures, options.spacingMeasures ?? 12);
  const capacity = starPowerCapacity(notes, timing, existing, options);
  if (!capacity || capacity.remaining === 0) return [];

  const sorted = [...notes].sort((a, b) => a.tick - b.tick);
  const lastTick = sorted[sorted.length - 1].tick + sorted[sorted.length - 1].length;
  const measures = timing.measures(0, lastTick + 1);
  const averagePerMeasure = sorted.length / measures.length;
  const minimumNotes = Math.max(4, Math.ceil(averagePerMeasure * phraseMeasures * 1.25));

  const existingRanges = manualStarPower(existing).map(
    (phrase) => [phrase.tick, phrase.tick + phrase.length] as const,
  );
  const avoid = options.avoid ?? [];

  interface Candidate {
    tick: number;
    length: number;
    notes: number;
    measure: number;
  }

  const candidates: Candidate[] = [];
  for (let index = 0; index + phraseMeasures <= measures.length; index++) {
    const startTick = measures[index].tick;
    const endTick =
      measures[index + phraseMeasures]?.tick ??
      startTick + timing.ticksPerMeasure(startTick) * phraseMeasures;
    let count = 0;
    for (const note of sorted) {
      if (note.tick >= endTick) break;
      if (note.tick >= startTick) count += 1;
    }
    if (count < minimumNotes) continue;
    const clearance = timing.ticksPerMeasure(startTick) * phraseMeasures;
    const crowded = existingRanges.some(
      ([start, end]) => startTick < end + clearance && endTick + clearance > start,
    );
    if (crowded) continue;
    const removed = avoid.some(
      (range) =>
        startTick < range.tick + range.length + clearance &&
        endTick + clearance > range.tick,
    );
    if (removed) continue;
    candidates.push({ tick: startTick, length: endTick - startTick, notes: count, measure: index });
  }

  if (!candidates.length) return [];

  candidates.sort((a, b) => b.notes - a.notes || a.measure - b.measure);

  const chosen: Candidate[] = [];
  for (const candidate of candidates) {
    if (chosen.length >= capacity.remaining) break;
    const tooClose = chosen.some(
      (other) =>
        Math.abs(other.measure - candidate.measure) < spacingMeasures ||
        (candidate.tick < other.tick + other.length && candidate.tick + candidate.length > other.tick),
    );
    if (tooClose) continue;
    chosen.push(candidate);
  }

  return chosen
    .sort((a, b) => a.tick - b.tick)
    .map(({ tick, length, notes: count }) => ({ tick, length, notes: count }));
}

export function withStarPowerSuggestions(
  phrases: Phrase[],
  suggestions: StarPowerSuggestion[],
  makeId: () => string,
): Phrase[] {
  const kept = phrases.filter((phrase) => !isReplaceable(phrase));
  const added: Phrase[] = suggestions.map(({ tick, length }) => ({
    id: makeId(),
    tick,
    length,
    kind: "starpower",
    auto: true,
  }));
  return [...kept, ...added].sort((a, b) => a.tick - b.tick);
}
