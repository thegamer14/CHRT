import type { Difficulty, InstrumentId, Note } from "./types";

const FIVE_FRET_LANES = [0, 1, 2, 3, 4];
const GHL_LANES = [0, 1, 2, 3, 4, 8];

interface DensityRule {
  gapBeats: number;
  maxSustainBeats: number;
  maxChord: number;
  keepSustains: boolean;
}

function densityRule(difficulty: Difficulty, bpm: number): DensityRule {
  switch (difficulty) {
    case "Expert":
      return { gapBeats: 0, maxSustainBeats: Infinity, maxChord: 5, keepSustains: true };
    case "Hard":
      return {
        gapBeats: bpm >= 160 ? 0.5 : 0.25,
        maxSustainBeats: 1,
        maxChord: 2,
        keepSustains: true,
      };
    case "Medium":
      return {
        gapBeats: bpm >= 150 ? 1 : 0.5,
        maxSustainBeats: 0.5,
        maxChord: 1,
        keepSustains: true,
      };
    default:
      return {
        gapBeats: bpm >= 130 ? 2 : 1,
        maxSustainBeats: 0,
        maxChord: 1,
        keepSustains: false,
      };
  }
}

export interface SimplifyContext {
  resolution: number;
  bpmAtTick: (tick: number) => number;
}

function rankCapFor(target: Difficulty, laneCount: number): number {
  switch (target) {
    case "Easy":
      return 2;
    case "Medium":
      return 3;
    case "Hard":
      return 4;
    default:
      return laneCount - 1;
  }
}

function simplifyLaneNotes(
  sourceNotes: Note[],
  target: Difficulty,
  context: SimplifyContext,
  lanes: number[],
): Note[] {
  const rankCap = rankCapFor(target, lanes.length);
  const topLane = lanes[Math.min(rankCap, lanes.length - 1)];
  const sorted = [...sourceNotes].sort((a, b) => a.tick - b.tick || a.type - b.type);

  const grouped: Note[] = [];
  let index = 0;
  while (index < sorted.length) {
    const tick = sorted[index].tick;
    const chord: Note[] = [];
    while (index < sorted.length && sorted[index].tick === tick) {
      chord.push(sorted[index]);
      index += 1;
    }
    const rule = densityRule(target, context.bpmAtTick(tick));
    let kept = chord
      .filter((note) => note.type >= 0)
      .map((note) => {
        if (note.type === 7) return { ...note };
        const rank = lanes.indexOf(note.type);
        if (rank < 0) return { ...note, type: topLane };
        return { ...note, type: lanes[Math.min(rank, rankCap)] };
      });

    if (rule.maxChord === 1) {
      kept = kept.slice(-1);
    } else if (kept.length > rule.maxChord) {
      kept = kept.slice(-rule.maxChord);
    }
    if (target === "Hard" && kept.some((n) => n.type === topLane) && kept.some((n) => n.type === 0)) {
      kept = kept.filter((n) => n.type !== 0 || kept.length === 1);
    }
    const seen = new Set<number>();
    kept = kept.filter((note) => {
      if (seen.has(note.type)) return false;
      seen.add(note.type);
      return true;
    });
    grouped.push(...kept);
  }

  const thinned: Note[] = [];
  let lastKept = -Infinity;
  for (const note of grouped) {
    const rule = densityRule(target, context.bpmAtTick(note.tick));
    const gapTicks = rule.gapBeats * context.resolution;
    if (note.tick - lastKept < gapTicks - 1) continue;
    thinned.push({ ...note });
    lastKept = note.tick;
  }

  for (let i = 0; i < thinned.length; i++) {
    const note = thinned[i];
    const rule = densityRule(target, context.bpmAtTick(note.tick));
    if (!rule.keepSustains) {
      note.length = 0;
      continue;
    }
    const next = thinned[i + 1];
    const gap = Math.max(1, Math.round(context.resolution / 8));
    const maxLength = next ? next.tick - note.tick - gap : Infinity;
    const capped = Math.min(
      note.length,
      rule.maxSustainBeats * context.resolution,
      maxLength,
    );
    note.length = Math.max(0, Math.round(capped));
    if (target === "Medium" && note.length > 0 && note.length < context.resolution / 8) {
      note.length = 0;
    }
  }

  return thinned;
}

function simplifyDrumNotes(sourceNotes: Note[], target: Difficulty, context: SimplifyContext): Note[] {
  const sorted = [...sourceNotes].sort((a, b) => a.tick - b.tick || a.type - b.type);
  const grouped: Note[] = [];
  let index = 0;
  while (index < sorted.length) {
    const tick = sorted[index].tick;
    const chord: Note[] = [];
    while (index < sorted.length && sorted[index].tick === tick) {
      chord.push(sorted[index]);
      index += 1;
    }
    const rule = densityRule(target, context.bpmAtTick(tick));
    let kept = chord.filter((note) => note.type >= 0).map((note) => ({ ...note }));
    if (rule.maxChord === 1) {
      kept = kept.slice(-1);
    } else if (kept.length > rule.maxChord) {
      kept = kept.slice(-rule.maxChord);
    }
    const seen = new Set<number>();
    kept = kept.filter((note) => {
      if (seen.has(note.type)) return false;
      seen.add(note.type);
      return true;
    });
    grouped.push(...kept);
  }

  const thinned: Note[] = [];
  let lastKept = -Infinity;
  for (const note of grouped) {
    const rule = densityRule(target, context.bpmAtTick(note.tick));
    const gapTicks = rule.gapBeats * context.resolution;
    if (note.tick - lastKept < gapTicks - 1) continue;
    thinned.push({ ...note, length: 0 });
    lastKept = note.tick;
  }
  return thinned;
}

export function simplifyNotes(
  sourceNotes: Note[],
  target: Difficulty,
  context: SimplifyContext,
): Note[] {
  if (target === "Expert") return sourceNotes.map((note) => ({ ...note }));
  return simplifyLaneNotes(sourceNotes, target, context, FIVE_FRET_LANES);
}

export function simplifyNotesFor(
  instrument: InstrumentId,
  sourceNotes: Note[],
  target: Difficulty,
  context: SimplifyContext,
): Note[] {
  if (target === "Expert") return sourceNotes.map((note) => ({ ...note }));
  if (instrument === "vocals") return [];
  if (instrument.startsWith("ghl")) {
    return simplifyLaneNotes(sourceNotes, target, context, GHL_LANES);
  }
  if (instrument === "drums") {
    return simplifyDrumNotes(sourceNotes, target, context);
  }
  return simplifyLaneNotes(sourceNotes, target, context, FIVE_FRET_LANES);
}

export function reduceFromExpert(
  notes: Note[],
  target: Difficulty,
  context: SimplifyContext,
): Note[] {
  return simplifyNotes(notes, target, context);
}
