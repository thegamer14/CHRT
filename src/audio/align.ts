import type { Timing } from "../core/timing";
import type { Chart, Difficulty, InstrumentId, Note } from "../core/types";
import { INSTRUMENT_ORDER, findTrack, isVocalPartInstrument } from "../core/types";

export interface ChartOffsetOptions {
  maxOffsetSeconds?: number;
  minOverlap?: number;
}

export interface ChartOffsetResult {
  offsetSeconds: number;
  score: number;
  contrast: number;
  matchedNotes: number;
  totalNotes: number;
}

export interface ChartInstrumentOption {
  instrument: InstrumentId;
  noteCount: number;
}

const HOP = 128;
const WINDOW = 512;
const SMOOTH_RADIUS = 2;
const RISE_GAIN = 40;
const FRAME_OFFSET_HOPS = 2.5;
const MIN_NOTES = 4;
const HIGH_PASS_HZ = 300;
const LOW_PASS_HZ = 3000;

const DIFFICULTY_ORDER: Difficulty[] = ["Expert", "Hard", "Medium", "Easy"];

interface Biquad {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

function biquad(kind: "highpass" | "lowpass", frequency: number, sampleRate: number): Biquad {
  const limited = Math.min(Math.max(10, frequency), sampleRate * 0.45);
  const w0 = (2 * Math.PI * limited) / sampleRate;
  const alpha = Math.sin(w0) / (2 * Math.SQRT1_2);
  const cos = Math.cos(w0);
  const a0 = 1 + alpha;
  if (kind === "highpass") {
    const b = (1 + cos) / 2;
    return { b0: b / a0, b1: (-(1 + cos)) / a0, b2: b / a0, a1: (-2 * cos) / a0, a2: (1 - alpha) / a0 };
  }
  const b = (1 - cos) / 2;
  return { b0: b / a0, b1: (1 - cos) / a0, b2: b / a0, a1: (-2 * cos) / a0, a2: (1 - alpha) / a0 };
}

function smoothOnset(onset: Float32Array, radius: number): Float32Array {
  if (radius <= 0) return onset;
  const length = onset.length;
  const out = new Float32Array(length);
  let sum = 0;
  for (let k = 0; k <= radius && k < length; k++) sum += onset[k];
  for (let i = 0; i < length; i++) {
    out[i] = sum / (radius * 2 + 1);
    const remove = i - radius;
    const add = i + radius + 1;
    if (remove >= 0) sum -= onset[remove];
    if (add < length) sum += onset[add];
  }
  return out;
}

export function chartInstrumentsWithNotes(chart: Chart): ChartInstrumentOption[] {
  const counts = new Map<InstrumentId, number>();
  for (const track of chart.tracks) {
    if (!track.notes.length) continue;
    counts.set(track.instrument, Math.max(counts.get(track.instrument) ?? 0, track.notes.length));
  }
  return INSTRUMENT_ORDER.filter((id) => counts.has(id)).map((id) => ({
    instrument: id,
    noteCount: counts.get(id) ?? 0,
  }));
}

function referenceNotes(chart: Chart, instrument: InstrumentId): Note[] {
  for (const difficulty of DIFFICULTY_ORDER) {
    const track = findTrack(chart, instrument, difficulty);
    if (track && track.notes.length) return track.notes;
  }
  return [];
}

export function noteOnsetTimes(chart: Chart, instrument: InstrumentId, timing: Timing): number[] {
  const notes = referenceNotes(chart, instrument);
  const seen = new Set<number>();
  const times: number[] = [];
  const vocal = isVocalPartInstrument(instrument);
  for (const note of notes) {
    if (vocal && note.slide) continue;
    if (seen.has(note.tick)) continue;
    seen.add(note.tick);
    times.push(timing.secondsAtTick(note.tick));
  }
  return times;
}

export function buildOnsetCurve(samples: Float32Array, sampleRate: number): Float32Array | null {
  if (sampleRate <= 0) return null;
  const blocksPerWindow = WINDOW / HOP;
  const blockCount = Math.floor(samples.length / HOP);
  const frameCount = blockCount - blocksPerWindow + 1;
  if (frameCount < 32) return null;
  const high = biquad("highpass", HIGH_PASS_HZ, sampleRate);
  const low = biquad("lowpass", LOW_PASS_HZ, sampleRate);
  const blockEnergy = new Float32Array(blockCount);
  let highZ1 = 0;
  let highZ2 = 0;
  let lowZ1 = 0;
  let lowZ2 = 0;
  let blockIndex = 0;
  let inBlock = 0;
  const total = blockCount * HOP;
  for (let i = 0; i < total; i++) {
    const input = samples[i];
    const highOut = high.b0 * input + highZ1;
    highZ1 = high.b1 * input - high.a1 * highOut + highZ2;
    highZ2 = high.b2 * input - high.a2 * highOut;
    const lowOut = low.b0 * highOut + lowZ1;
    lowZ1 = low.b1 * highOut - low.a1 * lowOut + lowZ2;
    lowZ2 = low.b2 * highOut - low.a2 * lowOut;
    blockEnergy[blockIndex] += lowOut * lowOut;
    inBlock += 1;
    if (inBlock === HOP) {
      inBlock = 0;
      blockIndex += 1;
    }
  }
  const energies = new Float32Array(frameCount);
  for (let i = 0; i < frameCount; i++) {
    let sum = 0;
    for (let k = 0; k < blocksPerWindow; k++) sum += blockEnergy[i + k];
    energies[i] = Math.sqrt(sum / WINDOW);
  }
  const onset = new Float32Array(frameCount);
  for (let i = 1; i < frameCount; i++) {
    const rise = Math.log1p(energies[i] * RISE_GAIN) - Math.log1p(energies[i - 1] * RISE_GAIN);
    onset[i] = rise > 0 ? rise : 0;
  }
  return smoothOnset(onset, SMOOTH_RADIUS);
}

export function estimateChartOffset(
  samples: Float32Array,
  sampleRate: number,
  noteTimes: readonly number[],
  options: ChartOffsetOptions = {},
): ChartOffsetResult | null {
  const onset = buildOnsetCurve(samples, sampleRate);
  if (!onset) return null;
  const frames = onset.length;
  const hopSeconds = HOP / sampleRate;
  const maxOffset = Math.max(0, options.maxOffsetSeconds ?? 20);
  const minOverlap = Math.max(0.1, Math.min(1, options.minOverlap ?? 0.5));

  const unique = new Set<number>();
  for (const time of noteTimes) {
    if (!Number.isFinite(time)) continue;
    unique.add(Math.round(time / hopSeconds - FRAME_OFFSET_HOPS));
  }
  const noteFrames = [...unique].sort((a, b) => a - b);
  const totalNotes = noteFrames.length;
  if (totalNotes < MIN_NOTES) return null;

  const prefix = new Float64Array(frames + 1);
  const prefixSq = new Float64Array(frames + 1);
  for (let i = 0; i < frames; i++) {
    const value = onset[i];
    prefix[i + 1] = prefix[i] + value;
    prefixSq[i + 1] = prefixSq[i] + value * value;
  }

  const maxFrames = Math.round(maxOffset / hopSeconds);
  const lagMin = -maxFrames;
  const lagCount = maxFrames * 2 + 1;
  const scores = new Float32Array(lagCount);
  scores.fill(Number.NaN);
  let bestScore = -Infinity;
  let bestIndex = -1;
  let bestCount = 0;

  for (let lag = lagMin; lag <= maxFrames; lag++) {
    let count = 0;
    let sum = 0;
    let first = frames;
    let last = -1;
    for (let k = 0; k < totalNotes; k++) {
      const idx = noteFrames[k] + lag;
      if (idx < 0 || idx >= frames) continue;
      count += 1;
      sum += onset[idx];
      if (idx < first) first = idx;
      if (idx > last) last = idx;
    }
    if (count < totalNotes * minOverlap || count < 2 || last <= first) continue;
    const span = last - first + 1;
    const mean = (prefix[last + 1] - prefix[first]) / span;
    const variance = Math.max(
      0,
      (prefixSq[last + 1] - prefixSq[first]) / span - mean * mean,
    );
    const noteVariance = count - (count * count) / span;
    if (variance <= 1e-12 || noteVariance <= 0) continue;
    const score = (sum - count * mean) / Math.sqrt(variance * span * noteVariance);
    const index = lag - lagMin;
    scores[index] = score;
    if (score > bestScore) {
      bestScore = score;
      bestIndex = index;
      bestCount = count;
    }
  }

  if (bestIndex < 0) return null;
  let fractional = 0;
  if (bestIndex > 0 && bestIndex < lagCount - 1) {
    const before = scores[bestIndex - 1];
    const at = scores[bestIndex];
    const after = scores[bestIndex + 1];
    if (Number.isFinite(before) && Number.isFinite(after)) {
      const denominator = before - 2 * at + after;
      if (denominator < -1e-12) {
        const delta = (0.5 * (before - after)) / denominator;
        if (Math.abs(delta) <= 0.5) fractional = delta;
      }
    }
  }

  let secondScore = 0;
  const spacing = Math.max(1, Math.round(0.5 / hopSeconds));
  for (let index = 0; index < lagCount; index++) {
    const value = scores[index];
    if (!Number.isFinite(value) || Math.abs(index - bestIndex) <= spacing) continue;
    if (value > secondScore) secondScore = value;
  }
  const contrast = bestScore > 0 ? bestScore / Math.max(secondScore, 1e-6) : 0;

  const bestLag = lagMin + bestIndex + fractional;
  return {
    offsetSeconds: bestLag * hopSeconds,
    score: bestScore,
    contrast,
    matchedNotes: bestCount,
    totalNotes,
  };
}

export const MIN_MATCH_SCORE = 0.032;

export function offsetMatchIsClear(result: ChartOffsetResult): boolean {
  return result.score >= MIN_MATCH_SCORE;
}
