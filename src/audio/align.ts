import type { Timing } from "../core/timing";
import type { Chart, Difficulty, InstrumentId, Note } from "../core/types";
import { INSTRUMENT_ORDER, findTrack, isVocalPartInstrument } from "../core/types";

export interface ChartOffsetOptions {
  maxOffsetSeconds?: number;
  minOverlap?: number;
  preferredOffsetSeconds?: number;
}

export interface ChartOffsetResult {
  offsetSeconds: number;
  score: number;
  contrast: number;
  coverage: number;
  matchedNotes: number;
  totalNotes: number;
}

export interface ChartInstrumentOption {
  instrument: InstrumentId;
  noteCount: number;
}

const FFT_SIZE = 1024;
const HOP = 256;
const SMOOTH_RADIUS = 1;
const FRAME_OFFSET_HOPS = 2;
const MIN_NOTES = 4;
const MAX_ONSET_HZ = 6000;
const ONSET_LOG_GAIN = 10;
const PEAK_SPACING_SECONDS = 0.4;
const PEAK_GAP_SECONDS = 0.6;
const TIE_RATIO = 0.95;
const ONSET_COVER_RATIO = 0.3;

const DIFFICULTY_ORDER: Difficulty[] = ["Expert", "Hard", "Medium", "Easy"];

interface FftTables {
  reverse: Uint32Array;
  cos: Float64Array;
  sin: Float64Array;
}

function buildFftTables(size: number): FftTables {
  const bits = Math.log2(size);
  const reverse = new Uint32Array(size);
  for (let i = 0; i < size; i++) {
    let value = 0;
    for (let bit = 0; bit < bits; bit++) value |= ((i >> bit) & 1) << (bits - 1 - bit);
    reverse[i] = value;
  }
  const cos = new Float64Array(size / 2);
  const sin = new Float64Array(size / 2);
  for (let i = 0; i < size / 2; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / size);
    sin[i] = Math.sin((2 * Math.PI * i) / size);
  }
  return { reverse, cos, sin };
}

const FFT_TABLES = buildFftTables(FFT_SIZE);
const HANN_WINDOW = new Float64Array(FFT_SIZE);
for (let i = 0; i < FFT_SIZE; i++) {
  HANN_WINDOW[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FFT_SIZE);
}

function fftInPlace(re: Float64Array, im: Float64Array, tables: FftTables): void {
  const size = re.length;
  for (let i = 0; i < size; i++) {
    const j = tables.reverse[i];
    if (j > i) {
      const real = re[i];
      re[i] = re[j];
      re[j] = real;
      const imag = im[i];
      im[i] = im[j];
      im[j] = imag;
    }
  }
  for (let length = 2; length <= size; length <<= 1) {
    const half = length >> 1;
    const step = size / length;
    for (let start = 0; start < size; start += length) {
      for (let k = 0; k < half; k++) {
        const wr = tables.cos[k * step];
        const wi = -tables.sin[k * step];
        const a = start + k;
        const b = a + half;
        const tr = re[b] * wr - im[b] * wi;
        const ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
      }
    }
  }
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
  const frameCount = Math.floor((samples.length - FFT_SIZE) / HOP) + 1;
  if (frameCount < 32) return null;
  const binCount = Math.min(
    FFT_SIZE / 2,
    Math.max(1, Math.round((MAX_ONSET_HZ * FFT_SIZE) / sampleRate)),
  );
  const re = new Float64Array(FFT_SIZE);
  const im = new Float64Array(FFT_SIZE);
  const previous = new Float64Array(binCount);
  const onset = new Float32Array(frameCount);
  for (let frame = 0; frame < frameCount; frame++) {
    const offset = frame * HOP;
    for (let i = 0; i < FFT_SIZE; i++) {
      re[i] = samples[offset + i] * HANN_WINDOW[i];
      im[i] = 0;
    }
    fftInPlace(re, im, FFT_TABLES);
    let flux = 0;
    for (let k = 0; k < binCount; k++) {
      const magnitude = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
      const value = Math.log1p(magnitude * ONSET_LOG_GAIN);
      if (frame > 0) {
        const rise = value - previous[k];
        if (rise > 0) flux += rise;
      }
      previous[k] = value;
    }
    onset[frame] = flux / binCount;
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
  const preferred = Number.isFinite(options.preferredOffsetSeconds)
    ? (options.preferredOffsetSeconds as number)
    : 0;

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
    }
  }

  if (bestIndex < 0) return null;

  const spacing = Math.max(1, Math.round(PEAK_SPACING_SECONDS / hopSeconds));
  const peaks: number[] = [];
  for (let i = 0; i < lagCount; i++) {
    const value = scores[i];
    if (!Number.isFinite(value)) continue;
    if (i > 0 && scores[i - 1] > value) continue;
    if (i < lagCount - 1 && scores[i + 1] > value) continue;
    let isPeak = true;
    const from = Math.max(0, i - spacing);
    const to = Math.min(lagCount - 1, i + spacing);
    for (let j = from; j <= to; j++) {
      if (j !== i && scores[j] > value) {
        isPeak = false;
        break;
      }
    }
    if (isPeak) peaks.push(i);
  }

  let chosenIndex = bestIndex;
  let chosenScore = bestScore;
  if (bestScore > 0) {
    const threshold = bestScore * TIE_RATIO;
    const preferredLag = preferred / hopSeconds;
    let bestDistance = Infinity;
    for (const index of peaks) {
      const value = scores[index];
      if (value < threshold) continue;
      const distance = Math.abs(lagMin + index - preferredLag);
      if (distance < bestDistance - 1e-9 || (Math.abs(distance - bestDistance) <= 1e-9 && value > chosenScore)) {
        chosenIndex = index;
        chosenScore = value;
        bestDistance = distance;
      }
    }
  }

  let fractional = 0;
  if (chosenIndex > 0 && chosenIndex < lagCount - 1) {
    const before = scores[chosenIndex - 1];
    const at = scores[chosenIndex];
    const after = scores[chosenIndex + 1];
    if (Number.isFinite(before) && Number.isFinite(after)) {
      const denominator = before - 2 * at + after;
      if (denominator < -1e-12) {
        const delta = (0.5 * (before - after)) / denominator;
        if (Math.abs(delta) <= 0.5) fractional = delta;
      }
    }
  }

  const chosenLag = lagMin + chosenIndex;
  let matchedNotes = 0;
  for (let k = 0; k < totalNotes; k++) {
    const idx = noteFrames[k] + chosenLag;
    if (idx >= 0 && idx < frames) matchedNotes += 1;
  }

  const gap = Math.max(1, Math.round(PEAK_GAP_SECONDS / hopSeconds));
  let farMax = 0;
  for (let i = 0; i < lagCount; i++) {
    if (Math.abs(i - chosenIndex) <= gap) continue;
    const value = scores[i];
    if (Number.isFinite(value) && value > farMax) farMax = value;
  }
  const contrast = farMax > 0 ? chosenScore / farMax : chosenScore > 0 ? Infinity : 0;

  let maxOnset = 0;
  for (let i = 0; i < frames; i++) {
    if (onset[i] > maxOnset) maxOnset = onset[i];
  }
  const coverThreshold = maxOnset * ONSET_COVER_RATIO;
  let covered = 0;
  for (const frame of noteFrames) {
    let value = 0;
    for (let d = -1; d <= 1; d++) {
      const idx = frame + chosenLag + d;
      if (idx >= 0 && idx < frames && onset[idx] > value) value = onset[idx];
    }
    if (coverThreshold > 0 && value >= coverThreshold) covered += 1;
  }
  const coverage = totalNotes > 0 ? covered / totalNotes : 0;

  return {
    offsetSeconds: (chosenLag + fractional) * hopSeconds,
    score: chosenScore,
    contrast,
    coverage,
    matchedNotes,
    totalNotes,
  };
}

export const MIN_MATCH_SCORE = 0.04;
export const MIN_MATCH_CONTRAST = 1.03;
export const MIN_MATCH_COVERAGE = 0.35;

export function offsetMatchIsClear(result: ChartOffsetResult): boolean {
  return (
    result.score >= MIN_MATCH_SCORE &&
    result.contrast >= MIN_MATCH_CONTRAST &&
    result.coverage >= MIN_MATCH_COVERAGE
  );
}
