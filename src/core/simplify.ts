import type { Difficulty, Note } from "./types";


const LANE_CAP: Record<Difficulty, number> = {
  Easy: 2,
  Medium: 3,
  Hard: 4,
  Expert: 4,
};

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

export function simplifyNotes(
  sourceNotes: Note[],
  target: Difficulty,
  context: SimplifyContext,
): Note[] {
  if (target === "Expert") return sourceNotes.map((note) => ({ ...note }));

  const laneCap = LANE_CAP[target];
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
      .map((note) => (note.type === 7 ? { ...note } : { ...note, type: Math.min(note.type, laneCap) }))
      .filter((note) => note.type >= 0);

    if (rule.maxChord === 1) {
      kept = kept.slice(-1);
    } else if (kept.length > rule.maxChord) {
      kept = kept.slice(-rule.maxChord);
    }
    if (target === "Hard" && kept.some((n) => n.type === 4) && kept.some((n) => n.type === 0)) {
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

export function reduceFromExpert(
  notes: Note[],
  target: Difficulty,
  context: SimplifyContext,
): Note[] {
  return simplifyNotes(notes, target, context);
}
