
import type { BpmPoint } from "./types";

export interface TempoEstimate {
  bpm: number;
  confidence: number;
  firstBeatSeconds: number;
}

export interface DetectOptions {
  minBpm?: number;
  maxBpm?: number;
  preferredBpm?: number;
  levelBpm?: number;
}

const FRAME = 1024;
const HOP = 512;

interface OnsetEnvelope {
  onset: Float32Array;
  frameCount: number;
  fps: number;
}

function buildEnvelope(samples: Float32Array, sampleRate: number): OnsetEnvelope | null {
  if (sampleRate <= 0) return null;
  const fps = sampleRate / HOP;
  const frameCount = Math.floor((samples.length - FRAME) / HOP);
  if (frameCount < 64) return null;

  const energy = new Float32Array(frameCount);
  for (let i = 0; i < frameCount; i++) {
    const offset = i * HOP;
    let sum = 0;
    for (let j = 0; j < FRAME; j++) {
      const value = samples[offset + j];
      sum += value * value;
    }
    energy[i] = Math.sqrt(sum / FRAME);
  }

  const onset = new Float32Array(frameCount);
  for (let i = 1; i < frameCount; i++) {
    onset[i] = Math.max(0, Math.log1p(energy[i] * 40) - Math.log1p(energy[i - 1] * 40));
  }
  let mean = 0;
  for (let i = 0; i < frameCount; i++) mean += onset[i];
  mean /= frameCount;
  for (let i = 0; i < frameCount; i++) onset[i] -= mean;

  return { onset, frameCount, fps };
}

function correlate(
  onset: Float32Array,
  start: number,
  end: number,
  minLag: number,
  maxLag: number,
): Float32Array {
  const scores = new Float32Array(maxLag + 2);
  for (let lag = minLag; lag <= maxLag; lag++) {
    let sum = 0;
    let energyA = 0;
    let energyB = 0;
    for (let i = start; i + lag < end; i++) {
      sum += onset[i] * onset[i + lag];
      energyA += onset[i] * onset[i];
      energyB += onset[i + lag] * onset[i + lag];
    }
    scores[lag] = energyA > 0 && energyB > 0 ? sum / Math.sqrt(energyA * energyB) : 0;
  }
  return scores;
}

interface LagRange {
  minLag: number;
  maxLag: number;
}

function effectiveMaxBpm(options: DetectOptions): number {
  const preferred = options.preferredBpm ?? options.levelBpm;
  if (preferred && preferred >= 30 && preferred <= 400) {
    return Math.max(options.maxBpm ?? 240, preferred * 1.05);
  }
  return options.maxBpm ?? 240;
}

function effectiveMinBpm(options: DetectOptions): number {
  const level = options.preferredBpm ?? options.levelBpm;
  if (level && level >= 30 && level <= 400) {
    return Math.min(options.minBpm ?? 50, level * 0.95);
  }
  return options.minBpm ?? 50;
}

function lagRange(fps: number, frameCount: number, options: DetectOptions): LagRange {
  const minBpm = effectiveMinBpm(options);
  const maxBpm = effectiveMaxBpm(options);
  if (options.preferredBpm && options.preferredBpm >= minBpm && options.preferredBpm <= maxBpm) {
    const centre = (fps * 60) / options.preferredBpm;
    return {
      minLag: Math.max(4, Math.floor(centre * 0.97)),
      maxLag: Math.min(frameCount - 8, Math.ceil(centre * 1.03)),
    };
  }
  return {
    minLag: Math.max(4, Math.round((fps * 60) / maxBpm)),
    maxLag: Math.min(frameCount - 8, Math.round((fps * 60) / minBpm)),
  };
}

function tempoPrior(bpm: number): number {
  return Math.exp(-Math.pow(Math.log2(bpm / 120) / 0.75, 2));
}

interface LagChoice {
  lag: number;
  bpm: number;
  score: number;
}

function pickLag(scores: Float32Array, fps: number, minLag: number, maxLag: number): LagChoice | null {
  let bestLag = -1;
  let bestValue = -Infinity;
  for (let lag = minLag; lag <= maxLag; lag++) {
    const bpm = (fps * 60) / lag;
    const prior = tempoPrior(bpm);
    let value = scores[lag] * (0.55 + 0.45 * prior);
    const doubleScore = scores[lag * 2];
    if (doubleScore > scores[lag] * 0.92) value *= 0.82;
    if (value > bestValue) {
      bestValue = value;
      bestLag = lag;
    }
  }
  if (bestLag < 0 || !Number.isFinite(bestValue)) return null;

  const left = scores[bestLag - 1] ?? 0;
  const centre = scores[bestLag];
  const right = scores[bestLag + 1] ?? 0;
  const denominator = left - 2 * centre + right;
  const shift = denominator !== 0 ? (0.5 * (left - right)) / denominator : 0;
  const period = bestLag + Math.max(-0.5, Math.min(0.5, shift));
  return {
    lag: bestLag,
    bpm: (fps * 60) / Math.max(1e-6, period),
    score: Math.max(0, Math.min(1, centre)),
  };
}

function lagScoreAt(
  scores: Float32Array,
  lag: number,
  fps: number,
  minLag: number,
  maxLag: number,
): number {
  if (lag < minLag || lag > maxLag) return 0;
  const raw = scores[lag] ?? 0;
  return raw * (0.55 + 0.45 * tempoPrior((fps * 60) / lag));
}

function beatPhase(onset: Float32Array, fps: number, period: number): number {
  let bestPhase = 0;
  let bestPhaseScore = -Infinity;
  for (let phase = 0; phase < Math.round(period); phase++) {
    let sum = 0;
    let count = 0;
    for (let k = 0; ; k++) {
      const index = Math.round(phase + k * period);
      if (index >= onset.length) break;
      sum += onset[index];
      count += 1;
    }
    const score = count > 0 ? sum / Math.sqrt(count) : 0;
    if (score > bestPhaseScore) {
      bestPhaseScore = score;
      bestPhase = phase;
    }
  }
  let phaseFrames = bestPhase;
  let refinedScore = bestPhaseScore;
  for (let phase = bestPhase - 1; phase <= bestPhase + 1; phase += 0.05) {
    const score = phaseScore(onset, period, phase);
    if (score > refinedScore) {
      refinedScore = score;
      phaseFrames = phase;
    }
  }
  if (phaseFrames > period / 2) phaseFrames -= period;
  while (phaseFrames < -period / 2) phaseFrames += period;
  return phaseFrames / fps;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function phaseScore(onset: Float32Array, periodFrames: number, phaseFrames: number): number {
  let sum = 0;
  let count = 0;
  let position = phaseFrames;
  while (position < 0) position += periodFrames;
  for (; position < onset.length - 1; position += periodFrames) {
    const left = Math.floor(position);
    const fraction = position - left;
    const value = Math.max(0, onset[left] * (1 - fraction) + onset[left + 1] * fraction);
    sum += value;
    count += 1;
  }
  return count > 0 ? sum / count : 0;
}

interface RefinedTempo {
  bpm: number;
  firstBeatSeconds: number;
  score: number;
}

function refineAround(
  onset: Float32Array,
  fps: number,
  anchor: number,
  spread = 0.02,
): RefinedTempo | null {
  const step = 0.0002;
  const steps = Math.max(1, Math.round((spread * 2) / step));
  const scores: number[] = [];
  let best: RefinedTempo = { bpm: anchor, firstBeatSeconds: 0, score: -1 };
  let bestIndex = 0;
  let bestPhase = 0;

  for (let index = 0; index <= steps; index++) {
    const bpm = anchor * (1 - spread + index * step);
    const period = (fps * 60) / bpm;
    if (period < 4) {
      scores.push(0);
      continue;
    }
    let localPhase = 0;
    let localScore = -1;
    for (let phase = 0; phase < period; phase += 1) {
      const score = phaseScore(onset, period, phase);
      if (score > localScore) {
        localScore = score;
        localPhase = phase;
      }
    }
    for (let phase = localPhase - 1; phase <= localPhase + 1; phase += 0.1) {
      const score = phaseScore(onset, period, phase);
      if (score > localScore) {
        localScore = score;
        localPhase = phase;
      }
    }
    scores.push(localScore);
    if (localScore > best.score) {
      best = { bpm, firstBeatSeconds: localPhase / fps, score: localScore };
      bestIndex = index;
      bestPhase = localPhase;
    }
  }

  if (!(best.score > 0)) return null;

  const left = scores[bestIndex - 1] ?? best.score;
  const right = scores[bestIndex + 1] ?? best.score;
  const denominator = left - 2 * best.score + right;
  const shift = denominator !== 0 ? Math.max(-1, Math.min(1, (0.5 * (left - right)) / denominator)) : 0;
  const refinedBpm = anchor * (1 - spread + (bestIndex + shift) * step);
  const refinedPeriod = (fps * 60) / refinedBpm;
  let refinedPhase = bestPhase;
  let refinedScore = best.score;
  for (let phase = bestPhase - 1; phase <= bestPhase + 1; phase += 0.05) {
          const score = phaseScore(onset, refinedPeriod, phase);
    if (score > refinedScore) {
      refinedScore = score;
      refinedPhase = phase;
    }
  }

  const periodSeconds = 60 / refinedBpm;
  let phaseSeconds = refinedPhase / fps;
  while (phaseSeconds > periodSeconds / 2) phaseSeconds -= periodSeconds;
  while (phaseSeconds < -periodSeconds / 2) phaseSeconds += periodSeconds;

  return { bpm: round3(refinedBpm), firstBeatSeconds: round3(phaseSeconds), score: refinedScore };
}

function estimateFromEnvelope(
  envelope: OnsetEnvelope,
  options: DetectOptions,
): TempoEstimate | null {
  const { minLag, maxLag } = lagRange(envelope.fps, envelope.frameCount, options);
  if (maxLag <= minLag) return null;

  const scores = correlate(envelope.onset, 0, envelope.frameCount, minLag, maxLag);
  const best = pickLag(scores, envelope.fps, minLag, maxLag);
  if (!best) return null;

  const minBpm = effectiveMinBpm(options);
  const maxBpm = effectiveMaxBpm(options);
  const preferred = options.preferredBpm;
  const anchor = preferred && preferred >= minBpm && preferred <= maxBpm ? preferred : best.bpm;
  const refined = refineAround(envelope.onset, envelope.fps, anchor);

  if (refined) {
    return {
      bpm: round3(Math.max(minBpm, Math.min(maxBpm, refined.bpm))),
      confidence: Math.round(Math.max(best.score, refined.score) * 1000) / 1000,
      firstBeatSeconds: refined.firstBeatSeconds,
    };
  }

  return {
    bpm: round3(best.bpm),
    confidence: Math.round(best.score * 1000) / 1000,
    firstBeatSeconds: Math.round(beatPhase(envelope.onset, envelope.fps, best.bpm > 0 ? (envelope.fps * 60) / best.bpm : 1) * 1000) / 1000,
  };
}

export function detectTempo(
  samples: Float32Array,
  sampleRate: number,
  options: DetectOptions = {},
): TempoEstimate | null {
  const envelope = buildEnvelope(samples, sampleRate);
  return envelope ? estimateFromEnvelope(envelope, options) : null;
}

export interface TempoSection {
  startSeconds: number;
  bpm: number;
  confidence: number;
}

export interface TempoMapEstimate {
  sections: TempoSection[];
  bpm: number;
  confidence: number;
  firstBeatSeconds: number;
  changes: boolean;
}

export function wouldCollapseTempoMap(
  existing: readonly BpmPoint[],
  estimate: { sections: readonly { bpm: number }[] },
): boolean {
  const existingBpms = existing.map((point) => point.bpm).filter((bpm) => bpm > 0);
  if (existingBpms.length < 2) return false;
  if (existingBpms.some((bpm) => bpm < 30 || bpm > 400)) return false;
  if (Math.max(...existingBpms) / Math.min(...existingBpms) <= 1.005) return false;
  const detected = estimate.sections.map((section) => section.bpm).filter((bpm) => bpm > 0);
  if (!detected.length) return true;
  return Math.max(...detected) / Math.min(...detected) <= 1.005;
}

export interface TempoMapOptions extends DetectOptions {
  windowSeconds?: number;
  hopSeconds?: number;
  tolerance?: number;
}

const METRICAL_RELATIVES = [1, 2, 1.5, 4 / 3, 0.75, 2 / 3, 0.5];

function metricalFactor(ratio: number, tolerance: number): number | null {
  for (const factor of METRICAL_RELATIVES) {
    if (Math.abs(ratio / factor - 1) <= tolerance) return factor;
  }
  return null;
}

function refineBoundary(
  onset: Float32Array,
  fps: number,
  lowSeconds: number,
  highSeconds: number,
  previousBpm: number,
  nextBpm: number,
  minLag: number,
  maxLag: number,
): number {
  const span = 4;
  const spanFrames = Math.round(span * fps);
  const previousLag = Math.round((fps * 60) / previousBpm);
  const nextLag = Math.round((fps * 60) / nextBpm);
  let low = lowSeconds;
  let high = highSeconds;
  if (!(high > low)) return Math.max(0, high);

  for (let step = 0; step < 6 && high - low > 1; step++) {
    const mid = (low + high) / 2;
    const startFrame = Math.max(0, Math.min(onset.length - spanFrames - 1, Math.round(mid * fps)));
    const endFrame = Math.min(onset.length, startFrame + spanFrames);
    if (endFrame - startFrame < 16) break;
    const scores = correlate(
      onset,
      startFrame,
      endFrame,
      Math.min(previousLag, nextLag, minLag),
      Math.max(previousLag, nextLag, minLag),
    );
    const previousScore = lagScoreAt(scores, previousLag, fps, minLag, maxLag);
    const nextScore = lagScoreAt(scores, nextLag, fps, minLag, maxLag);
    if (nextScore > previousScore) high = mid + span / 2;
    else low = mid + span / 2;
  }
  return Math.max(0, Math.min(highSeconds, (low + high) / 2));
}

export function detectTempoMap(
  samples: Float32Array,
  sampleRate: number,
  options: TempoMapOptions = {},
): TempoMapEstimate | null {
  const envelope = buildEnvelope(samples, sampleRate);
  if (!envelope) return null;
  const { onset, frameCount, fps } = envelope;

  const base = estimateFromEnvelope(envelope, options);
  if (!base) return null;
  const minBpm = effectiveMinBpm(options);
  const maxBpm = effectiveMaxBpm(options);

  const windowSeconds = Math.max(6, options.windowSeconds ?? 16);
  const hopSeconds = Math.max(1, Math.min(windowSeconds / 4, options.hopSeconds ?? 4));
  const tolerance = options.tolerance ?? 0.12;
  const windowFrames = Math.max(32, Math.round(windowSeconds * fps));
  const hopFrames = Math.max(8, Math.round(hopSeconds * fps));
  const { minLag, maxLag } = lagRange(fps, frameCount, options);

  const single: TempoMapEstimate = {
    sections: [{ startSeconds: 0, bpm: base.bpm, confidence: base.confidence }],
    bpm: base.bpm,
    confidence: base.confidence,
    firstBeatSeconds: base.firstBeatSeconds,
    changes: false,
  };
  if (maxLag <= minLag || frameCount < windowFrames + 8) return single;

  const raw: Float32Array[] = [];
  const starts: number[] = [];
  for (let startFrame = 0; startFrame + windowFrames <= frameCount; startFrame += hopFrames) {
    raw.push(correlate(onset, startFrame, startFrame + windowFrames, minLag, maxLag));
    starts.push(startFrame / fps);
  }
  if (raw.length < 3) return single;

  const smoothed = raw.map((_, index) => {
    const acc = new Float32Array(maxLag + 2);
    let count = 0;
    for (let k = Math.max(0, index - 2); k <= Math.min(raw.length - 1, index + 2); k++) {
      const scores = raw[k];
      for (let lag = minLag; lag <= maxLag; lag++) acc[lag] += scores[lag];
      count += 1;
    }
    for (let lag = minLag; lag <= maxLag; lag++) acc[lag] /= count;
    return acc;
  });

  interface Section {
    startSeconds: number;
    buckets: Map<number, { weight: number; sum: number; count: number }>;
  }
  const newSection = (bpm: number, startSeconds: number): Section => ({
    startSeconds,
    buckets: new Map([[1, { weight: 1, sum: bpm, count: 1 }]]),
  });
  const addReading = (section: Section, factor: number, bpm: number, weight: number) => {
    const bucket = section.buckets.get(factor) ?? { weight: 0, sum: 0, count: 0 };
    bucket.weight += weight;
    bucket.sum += bpm * weight;
    bucket.count += 1;
    section.buckets.set(factor, bucket);
  };
  const dominantBucket = (section: Section) => {
    let best: { weight: number; sum: number; count: number } | null = null;
    for (const bucket of section.buckets.values()) {
      if (!best || bucket.weight > best.weight) best = bucket;
    }
    return best;
  };
  const sectionBpm = (section: Section): number => {
    const bucket = dominantBucket(section);
    return bucket && bucket.weight > 0 ? bucket.sum / bucket.weight : base.bpm;
  };

  const firstPick = pickLag(smoothed[0], fps, minLag, maxLag);
  const anchored =
    options.preferredBpm &&
    options.preferredBpm >= minBpm &&
    options.preferredBpm <= maxBpm;
  let current = anchored ? base.bpm : firstPick?.bpm ?? base.bpm;
  let section = newSection(current, 0);
  let pending: { bpm: number; startSeconds: number; count: number } | null = null;
  const finished: Section[] = [];

  for (let index = 0; index < smoothed.length; index++) {
    const scores = smoothed[index];
    const best = pickLag(scores, fps, minLag, maxLag);
    const startSeconds = starts[index];
    if (!best || best.score < 0.08) {
      pending = null;
      continue;
    }

    const ratio = best.bpm / current;
    const factor = metricalFactor(ratio, 0.06);
    if (Math.abs(ratio - 1) <= tolerance || factor !== null) {
      addReading(section, factor ?? 1, best.bpm, best.score);
      pending = null;
      continue;
    }

    const currentLag = Math.round((fps * 60) / current);
    const currentScore = lagScoreAt(scores, currentLag, fps, minLag, maxLag);
    if (!(best.score > currentScore * 1.3 && best.score > 0.1)) {
      pending = null;
      continue;
    }

    if (pending && Math.abs(best.bpm - pending.bpm) <= pending.bpm * 0.05) {
      pending.bpm = (pending.bpm + best.bpm) / 2;
      pending.count += 1;
      if (pending.count >= 4) {
        finished.push(section);
        current = pending.bpm;
        section = newSection(current, pending.startSeconds);
        pending = null;
      }
      continue;
    }
    pending = { bpm: best.bpm, startSeconds, count: 1 };
  }
  finished.push(section);

  const totalSeconds = samples.length / sampleRate;
  const minSpan = Math.max(12, hopSeconds * 4);

  const kept: Section[] = [];
  for (let index = 0; index < finished.length; index++) {
    const entry = finished[index];
    const end = finished[index + 1]?.startSeconds ?? totalSeconds;
    const span = end - entry.startSeconds;
    if (kept.length && span < minSpan) {
      const previous = kept[kept.length - 1];
      for (const [factor, bucket] of entry.buckets) {
        const target = previous.buckets.get(factor) ?? { weight: 0, sum: 0, count: 0 };
        target.weight += bucket.weight;
        target.sum += bucket.sum;
        target.count += bucket.count;
        previous.buckets.set(factor, target);
      }
      continue;
    }
    kept.push(entry);
  }

  const sectionWeight = (entry: Section): number => {
    let weight = 0;
    for (const bucket of entry.buckets.values()) weight += bucket.weight;
    return weight;
  };
  const levelled: Section[] = [];
  for (const entry of kept) {
    const previous = levelled[levelled.length - 1];
    if (previous) {
      const factor = metricalFactor(sectionBpm(entry) / sectionBpm(previous), 0.06);
      if (factor !== null) {
        if (sectionWeight(entry) > sectionWeight(previous)) previous.buckets = entry.buckets;
        continue;
      }
    }
    levelled.push(entry);
  }

  for (let index = 1; index < levelled.length; index++) {
    const previousStart = levelled[index - 1].startSeconds;
    const low = Math.min(previousStart + 1, levelled[index].startSeconds);
    const high = Math.max(levelled[index].startSeconds + hopSeconds, low + 1);
    levelled[index].startSeconds = refineBoundary(
      onset,
      fps,
      low,
      Math.min(high, totalSeconds),
      sectionBpm(levelled[index - 1]),
      sectionBpm(levelled[index]),
      minLag,
      maxLag,
    );
    if (levelled[index].startSeconds <= previousStart) {
      levelled[index].startSeconds = Math.min(totalSeconds, previousStart + 1);
    }
  }
  levelled[0].startSeconds = 0;

  const refinedSectionBpms = levelled.map((entry, index) => {
    const from = Math.max(0, Math.floor(entry.startSeconds * fps));
    const to = Math.min(
      frameCount,
      Math.max(from + 16, Math.floor((levelled[index + 1]?.startSeconds ?? totalSeconds) * fps)),
    );
    if (to - from < 48) return sectionBpm(entry);
    const local = refineLocalTempo(onset, fps, from, to, sectionBpm(entry), 0.02);
    if (!local || !(local.bpm > 0)) return sectionBpm(entry);
    return options.preferredBpm && Math.abs(local.bpm / options.preferredBpm - 1) <= 0.005
      ? options.preferredBpm
      : local.bpm;
  });

  const sections: TempoSection[] = levelled.map((entry, index) => {
    const bucket = dominantBucket(entry);
    return {
      startSeconds: Math.round(entry.startSeconds * 1000) / 1000,
      bpm: round3(Math.max(minBpm, Math.min(maxBpm, refinedSectionBpms[index]))),
      confidence:
        Math.round(
          Math.min(1, bucket && bucket.count > 0 ? bucket.weight / bucket.count : base.confidence) * 1000,
        ) / 1000,
    };
  });

  let totalWeight = 0;
  let weighted = 0;
  for (let index = 0; index < levelled.length; index++) {
    const bucket = dominantBucket(levelled[index]);
    if (!bucket || bucket.count === 0) continue;
    weighted += refinedSectionBpms[index] * bucket.weight;
    totalWeight += bucket.weight;
  }

  return {
    sections,
    bpm: round3(
      Math.max(minBpm, Math.min(maxBpm, totalWeight > 0 ? weighted / totalWeight : base.bpm)),
    ),
    confidence: Math.round(base.confidence * 1000) / 1000,
    firstBeatSeconds: base.firstBeatSeconds,
    changes: sections.length > 1,
  };
}

export interface BeatTempoPoint {
  beat: number;
  seconds: number;
  bpm: number;
}

export interface BeatTempoMapEstimate {
  points: BeatTempoPoint[];
  bpm: number;
  confidence: number;
  firstBeatSeconds: number;
  beatCount: number;
  changes: boolean;
}

export interface BeatTempoMapOptions extends DetectOptions {
  changeTolerance?: number;
  maxPoints?: number;
  windowBeats?: number;
  fitBeats?: number;
}

interface LocalTempoEstimate {
  bpm: number;
  phase: number;
  score: number;
}

function phaseScoreInRange(
  onset: Float32Array,
  start: number,
  end: number,
  periodFrames: number,
  phaseFrames: number,
): number {
  let sum = 0;
  let count = 0;
  let position = start + phaseFrames;
  while (position < start) position += periodFrames;
  for (; position < end - 1; position += periodFrames) {
    const left = Math.floor(position);
    const fraction = position - left;
    const value = Math.max(0, onset[left] * (1 - fraction) + onset[left + 1] * fraction);
    sum += value;
    count += 1;
  }
  return count > 0 ? sum / count : 0;
}

function refineLocalTempo(
  onset: Float32Array,
  fps: number,
  start: number,
  end: number,
  centreBpm: number,
  spread: number,
): LocalTempoEstimate | null {
  const step = 0.0002;
  const count = Math.round((spread * 2) / step);
  const scores: number[] = [];
  let best: LocalTempoEstimate = { bpm: centreBpm, phase: 0, score: -1 };
  let bestIndex = 0;

  for (let index = 0; index <= count; index++) {
    const bpm = centreBpm * (1 - spread + index * step);
    const period = (fps * 60) / bpm;
    if (period < 4) {
      scores.push(0);
      continue;
    }
    let localPhase = 0;
    let localScore = -1;
    const phaseLimit = Math.max(1, Math.min(Math.ceil(period), end - start - 1));
    for (let phase = 0; phase < phaseLimit; phase++) {
      const score = phaseScoreInRange(onset, start, end, period, phase);
      if (score > localScore) {
        localScore = score;
        localPhase = phase;
      }
    }
    for (let phase = localPhase - 1; phase <= localPhase + 1; phase += 0.1) {
      const score = phaseScoreInRange(onset, start, end, period, phase);
      if (score > localScore) {
        localScore = score;
        localPhase = phase;
      }
    }
    scores.push(localScore);
    if (localScore > best.score) {
      best = { bpm, phase: localPhase, score: localScore };
      bestIndex = index;
    }
  }

  if (!(best.score > 0)) return null;

  const left = scores[bestIndex - 1] ?? best.score;
  const right = scores[bestIndex + 1] ?? best.score;
  const denominator = left - 2 * best.score + right;
  const shift =
    denominator !== 0 ? Math.max(-1, Math.min(1, (0.5 * (left - right)) / denominator)) : 0;
  const bpm = centreBpm * (1 - spread + (bestIndex + shift) * step);
  const period = (fps * 60) / bpm;
  let phase = best.phase;
  let score = best.score;
  for (let candidate = best.phase - 1; candidate <= best.phase + 1; candidate += 0.05) {
    const value = phaseScoreInRange(onset, start, end, period, candidate);
    if (value > score) {
      score = value;
      phase = candidate;
    }
  }
  return { bpm, phase: ((phase % period) + period) % period, score };
}

interface OnsetPeak {
  seconds: number;
  strength: number;
}

function collectOnsetPeaks(
  onset: Float32Array,
  fps: number,
  limitSeconds: number,
  max = 24,
): OnsetPeak[] {
  const raw: OnsetPeak[] = [];
  let strongest = 0;
  const to = Math.min(onset.length - 2, Math.round(limitSeconds * fps));
  for (let index = 1; index <= to; index++) {
    const value = onset[index];
    if (value <= 0) continue;
    strongest = Math.max(strongest, value);
    if (value < onset[index - 1] || value < onset[index + 1]) continue;
    const left = onset[index - 1];
    const right = onset[index + 1];
    const denominator = left - 2 * value + right;
    const shift = denominator !== 0
      ? Math.max(-0.5, Math.min(0.5, (0.5 * (left - right)) / denominator))
      : 0;
    raw.push({ seconds: (index + shift) / fps, strength: value });
  }
  const floor = Math.max(0.006, strongest * 0.3);
  return raw.filter((peak) => peak.strength >= floor).slice(0, max);
}

interface OnsetStats {
  strong: number;
}

function onsetStats(onset: Float32Array): OnsetStats {
  const peaks: number[] = [];
  let strongest = 0;
  for (let index = 1; index < onset.length - 1; index++) {
    const value = onset[index];
    if (value <= 0) continue;
    strongest = Math.max(strongest, value);
    if (value < onset[index - 1] || value < onset[index + 1]) continue;
    peaks.push(value);
  }
  if (!peaks.length || strongest <= 0) return { strong: 0 };
  const significant = peaks
    .filter((value) => value >= strongest * 0.18)
    .sort((a, b) => a - b);
  const typical = significant.length
    ? significant[Math.floor(significant.length / 2)]
    : strongest;
  return { strong: typical };
}

function bestPeakNear(
  onset: Float32Array,
  fps: number,
  centreSeconds: number,
  radiusSeconds: number,
  sigmaSeconds: number,
): OnsetPeak | null {
  const from = Math.max(1, Math.floor((centreSeconds - radiusSeconds) * fps));
  const to = Math.min(onset.length - 2, Math.ceil((centreSeconds + radiusSeconds) * fps));
  const sigma = Math.max(1e-3, sigmaSeconds);
  let best: OnsetPeak | null = null;
  let bestWeight = 0;
  for (let index = from; index <= to; index++) {
    const value = onset[index];
    if (value <= 0.004 || value < onset[index - 1] || value < onset[index + 1]) continue;
    const left = onset[index - 1];
    const right = onset[index + 1];
    const denominator = left - 2 * value + right;
    const shift =
      denominator !== 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (left - right)) / denominator)) : 0;
    const seconds = (index + shift) / fps;
    const distance = seconds - centreSeconds;
    const weight = value * Math.exp(-0.5 * Math.pow(distance / sigma, 2));
    if (weight > bestWeight) {
      bestWeight = weight;
      best = { seconds, strength: value };
    }
  }
  return best;
}

export function detectBeatTempoMap(
  samples: Float32Array,
  sampleRate: number,
  options: BeatTempoMapOptions = {},
): BeatTempoMapEstimate | null {
  const envelope = buildEnvelope(samples, sampleRate);
  if (!envelope) return null;
  const base = estimateFromEnvelope(envelope, options);
  if (!base) return null;
  const { onset, frameCount, fps } = envelope;
  const duration = samples.length / sampleRate;
  if (!(duration > 0) || !(base.bpm > 0)) return null;

  const onsetLatency = HOP / sampleRate;
  const minBpm = effectiveMinBpm(options);
  const maxBpm = effectiveMaxBpm(options);
  const levelBpm =
    options.levelBpm && options.levelBpm >= minBpm && options.levelBpm <= maxBpm
      ? options.levelBpm
      : undefined;
  const lockedBpm =
    options.preferredBpm && options.preferredBpm >= minBpm && options.preferredBpm <= maxBpm
      ? options.preferredBpm
      : levelBpm;
  const openingPeaks = collectOnsetPeaks(onset, fps, Math.min(8, duration));

  let openingBpm = 0;
  let openingPhase = 0;
  const openingFrames = Math.min(frameCount, Math.round(Math.min(20, duration) * fps));
  if (openingFrames > 64) {
    const range = lagRange(fps, frameCount, options);
    const openingScores = correlate(onset, 0, openingFrames, range.minLag, range.maxLag);
    const openingPick = pickLag(openingScores, fps, range.minLag, range.maxLag);
    const openingMeasure =
      openingPick && openingPick.score >= 0.1
        ? refineLocalTempo(onset, fps, 0, openingFrames, openingPick.bpm, 0.02)
        : null;
    if (openingMeasure && openingMeasure.bpm >= minBpm && openingMeasure.bpm <= maxBpm) {
      openingBpm = openingMeasure.bpm;
      openingPhase = openingMeasure.phase / fps;
    }
  }

  let bpm = Math.max(minBpm, Math.min(maxBpm, base.bpm));
  let seconds = base.firstBeatSeconds;
  if (levelBpm) bpm = levelBpm;
  if (openingBpm > 0) {
    const openingShift = Math.abs(openingBpm / bpm - 1);
    if (openingShift <= (levelBpm ? 0.04 : 0.35)) {
      bpm = openingBpm;
      if (openingShift > 0.04) seconds = openingPhase;
    }
  }
  if (openingPeaks.length >= 4) {
    const period = 60 / bpm;
    if (openingPeaks[0].seconds <= period * 2.5) {
      const endFrame = Math.min(frameCount, Math.ceil(period * 2.5 * fps));
      let bestPhase = seconds;
      let bestScore = -1;
      for (let delta = -period * 0.3; delta <= period * 0.3; delta += 0.002) {
        const candidate = seconds + delta;
        const score = phaseScoreInRange(onset, 0, endFrame, period * fps, candidate * fps);
        if (score > bestScore) {
          bestScore = score;
          bestPhase = candidate;
        }
      }
      seconds = bestPhase;
    }
  }

  let anchorBpm = bpm;

  const initialPeriod = 60 / bpm;
  if (Math.abs(seconds) > Math.max(0.04, initialPeriod * 0.08)) {
    seconds -= Math.floor(seconds / initialPeriod) * initialPeriod;
    if (seconds < 0) seconds += initialPeriod;
  } else {
    seconds = 0;
  }

  const tracked: { seconds: number; bpm: number }[] = [];
  const snappedBeats: boolean[] = [];
  const snappedTimes: number[] = [];
  const attackHistory: boolean[] = [];
  const stats = onsetStats(onset);
  const strongFloor = stats.strong > 0 ? stats.strong * 0.3 : 0;
  const fastestPeriod = 60 / Math.max(1, maxBpm);
  const maxBeats = Math.min(50000, Math.ceil(duration / fastestPeriod) + 8);
  const windowBeats = Math.max(2, Math.min(16, options.windowBeats ?? 4));
  for (let index = 0; index < maxBeats && seconds < duration - 1e-3; index++) {
    const periodSeconds = 60 / bpm;
    const halfWindow = Math.min(10, Math.max(1.2, periodSeconds * windowBeats));
    const start = Math.max(0, Math.floor((seconds - halfWindow) * fps));
    const end = Math.min(frameCount, Math.ceil((seconds + halfWindow) * fps));

    const attack = bestPeakNear(onset, fps, seconds, periodSeconds * 0.3, periodSeconds * 0.12);
    const hasAttack = attack !== null && attack.strength >= strongFloor;
    attackHistory.push(hasAttack);
    if (attackHistory.length > 8) attackHistory.shift();
    const attackRate =
      attackHistory.reduce((sum, value) => sum + (value ? 1 : 0), 0) / attackHistory.length;

    if (hasAttack && attackRate >= 0.4 && end - start > 24) {
      const centreLag = (fps * 60) / bpm;
      const minLag = Math.max(4, Math.floor(centreLag * 0.72));
      const maxLag = Math.min(end - start - 2, Math.ceil(centreLag * 1.35));
      if (maxLag > minLag) {
        const scores = correlate(onset, start, end, minLag, maxLag);
        const pick = pickLag(scores, fps, minLag, maxLag);
        if (pick) {
          const factor = metricalFactor(pick.bpm / anchorBpm, 0.04) ?? 1;
          const measured = refineLocalTempo(onset, fps, start, end, pick.bpm / factor, 0.012);
          if (measured) {
            const periodFrames = (fps * 60) / bpm;
            const currentPhase =
              ((((seconds * fps - start) % periodFrames) + periodFrames) % periodFrames);
            const currentScore = phaseScoreInRange(onset, start, end, periodFrames, currentPhase);
            const sameLevel = Math.abs(measured.bpm / bpm - 1) <= 0.012;
            const maxStep = 0.06;
            const nextBpm = Math.max(
              bpm * (1 - maxStep),
              Math.min(bpm * (1 + maxStep), measured.bpm),
            );
            const withinBand = Math.abs(nextBpm / anchorBpm - 1) <= 0.08;
            if (sameLevel || (withinBand && measured.score > currentScore * 1.15)) {
              const limited = Math.max(minBpm, Math.min(maxBpm, nextBpm));
              const trusted = Math.abs(limited - measured.bpm) < 1e-6;
              bpm = limited;
              if (trusted) {
                const nextPeriod = (fps * 60) / bpm;
                const gridStart = start + measured.phase;
                const predicted = seconds * fps;
                const corrected =
                  gridStart + Math.round((predicted - gridStart) / nextPeriod) * nextPeriod;
                if (Math.abs(corrected - predicted) <= nextPeriod * 0.25) {
                  seconds = corrected / fps;
                }
              }
            }
          }
        }
      }
    }

    let peak = hasAttack
      ? bestPeakNear(onset, fps, seconds, periodSeconds * 0.35, periodSeconds * 0.14)
      : null;
    let fallbackBpm = 0;
    if (
      (!peak || peak.strength < strongFloor * 0.5) &&
      attackRate >= 0.5 &&
      snappedBeats[snappedBeats.length - 1] === true &&
      snappedTimes.length > 0
    ) {
      const wide = bestPeakNear(
        onset,
        fps,
        seconds + periodSeconds * 0.45,
        periodSeconds * 0.15,
        periodSeconds * 0.08,
      );
      if (wide && wide.strength >= strongFloor * 0.5) {
        const last = snappedTimes[snappedTimes.length - 1];
        const interval = wide.seconds + onsetLatency - last;
        const intervalBpm = interval > 0 ? 60 / interval : 0;
        const ratio = intervalBpm / bpm;
        if (ratio >= 0.6 && ratio <= 0.92) {
          peak = wide;
          fallbackBpm = Math.max(bpm * 0.7, Math.min(bpm * 0.92, intervalBpm));
        }
      }
    }
    let didSnap = false;
    if (peak && peak.strength >= strongFloor * 0.5) {
      didSnap = true;
      if (fallbackBpm > 0) {
        bpm = Math.max(minBpm, Math.min(maxBpm, fallbackBpm));
        anchorBpm = bpm;
      }
      seconds = peak.seconds + onsetLatency;
      snappedTimes.push(seconds);
      if (snappedTimes.length > 9) snappedTimes.shift();
      if (snappedTimes.length >= 4) {
        const intervals: number[] = [];
        for (let k = 1; k < snappedTimes.length; k++) {
          intervals.push(snappedTimes[k] - snappedTimes[k - 1]);
        }
        const recent = intervals.slice(-3);
        intervals.sort((a, b) => a - b);
        const median = intervals[Math.floor(intervals.length / 2)];
        const stable =
          intervals.filter((interval) => Math.abs(interval / median - 1) <= 0.07).length >=
          intervals.length - 1;
        const recentMedian = [...recent].sort((a, b) => a - b)[1] ?? 0;
        const confirmed =
          recent.length === 3 &&
          recentMedian > 0 &&
          recent.every((interval) => Math.abs(interval / recentMedian - 1) <= 0.04);
        const intervalBpm = median > 0 ? 60 / median : 0;
        if (stable && intervalBpm >= minBpm && intervalBpm <= maxBpm) {
          const anchorRatio = intervalBpm / anchorBpm;
          if (anchorRatio >= 0.88 && anchorRatio <= 1.12) {
            const target = Math.max(minBpm, Math.min(maxBpm, intervalBpm));
            bpm = bpm * 0.55 + target * 0.45;
            if (Math.abs(bpm / anchorBpm - 1) <= 0.04) {
              const room = anchorBpm * 0.006;
              anchorBpm += Math.max(-room, Math.min(room, bpm - anchorBpm));
            }
          } else if (confirmed && anchorRatio >= 0.7 && anchorRatio <= 1.4) {
            bpm = Math.max(minBpm, Math.min(maxBpm, intervalBpm));
            anchorBpm = bpm;
          }
        }
      }
    }

    snappedBeats.push(didSnap);
    tracked.push({ seconds, bpm });
    seconds += 60 / bpm;
  }

  if (tracked.length > 2 && !snappedBeats[0] && snappedBeats[1]) {
    const period = 60 / tracked[1].bpm;
    const aligned = tracked[1].seconds - period;
    if (Math.abs(aligned - tracked[0].seconds) <= period * 0.4) {
      tracked[0] = { seconds: Math.max(0, aligned), bpm: tracked[0].bpm };
    }
  }

  if (tracked.length < 4) return null;

  const radius = Math.max(2, Math.min(24, Math.round(options.fitBeats ?? 8)));
  const intervalBpm = tracked.slice(0, -1).map((beat, index) => {
    const interval = tracked[index + 1].seconds - beat.seconds;
    return interval > 0 ? 60 / interval : 0;
  });
  const boundaries: number[] = [0];
  for (let index = 1; index + 1 < intervalBpm.length; index++) {
    const previous = intervalBpm[index - 1];
    const current = intervalBpm[index];
    const next = intervalBpm[index + 1];
    if (
      previous > 0 &&
      current > 0 &&
      next > 0 &&
      Math.abs(current / previous - 1) > 0.045 &&
      Math.abs(next / current - 1) < 0.08
    ) {
      boundaries.push(index);
    }
  }
  boundaries.push(tracked.length);

  const fitTempo = (from: number, to: number): number => {
    let count = 0;
    let sumX = 0;
    let sumY = 0;
    let sumXX = 0;
    let sumXY = 0;
    for (let k = from; k <= to; k++) {
      const x = k - from;
      sumX += x;
      sumY += tracked[k].seconds;
      sumXX += x * x;
      sumXY += x * tracked[k].seconds;
      count += 1;
    }
    const denominator = count * sumXX - sumX * sumX;
    const slope = denominator !== 0 ? (count * sumXY - sumX * sumY) / denominator : 0;
    return slope > 0 ? 60 / slope : 0;
  };

  const smoothed = tracked.map((_, index) => {
    let segmentStart = 0;
    let segmentEnd = tracked.length - 1;
    for (let i = 0; i < boundaries.length; i++) {
      if (boundaries[i] <= index) segmentStart = boundaries[i];
      if (boundaries[i] > index) {
        segmentEnd = boundaries[i] - 1;
        break;
      }
    }
    let from = Math.max(segmentStart, index - radius);
    let to = Math.min(segmentEnd, index + radius);
    if (to - from < 3) {
      from = Math.max(0, Math.min(index - radius, tracked.length - 1 - radius * 2));
      to = Math.min(tracked.length - 1, from + radius * 2);
    }
    return fitTempo(from, to) || tracked[index].bpm;
  });

  for (let segment = 0; segment + 1 < boundaries.length; segment++) {
    const fromBeat = boundaries[segment];
    const toBeat = boundaries[segment + 1] - 1;
    if (toBeat - fromBeat < 3) continue;
    const firstBpm = smoothed[fromBeat];
    const lastBpm = smoothed[toBeat];
    const average = (firstBpm + lastBpm) / 2;
    if (!(average > 0)) continue;
    if (Math.abs(lastBpm - firstBpm) / average > 0.01) continue;
    const fromFrame = Math.max(0, Math.floor(tracked[fromBeat].seconds * fps));
    const toFrame = Math.min(frameCount - 1, Math.ceil(tracked[toBeat].seconds * fps));
    if (toFrame - fromFrame < 32) continue;
    const local = refineLocalTempo(onset, fps, fromFrame, toFrame, average, 0.01);
    if (!local || !(local.bpm > 0)) continue;
    const measured =
      lockedBpm && Math.abs(local.bpm / lockedBpm - 1) <= 0.005 ? lockedBpm : local.bpm;
    for (let index = fromBeat; index <= toBeat; index++) smoothed[index] = measured;
  }

  const tolerance = Math.max(0, options.changeTolerance ?? 0.0005);
  const maxPoints = Math.max(2, options.maxPoints ?? 4096);
  const clampBpm = (value: number) => Math.max(minBpm, Math.min(maxBpm, value));
  const points: BeatTempoPoint[] = [
    { beat: 0, seconds: round3(tracked[0].seconds), bpm: round3(clampBpm(smoothed[0])) },
  ];
  for (let index = 1; index < tracked.length && points.length < maxPoints; index++) {
    const previous = points[points.length - 1];
    const bpmNow = clampBpm(smoothed[index]);
    if (Math.abs(bpmNow - previous.bpm) / previous.bpm < tolerance) continue;
    points.push({
      beat: index,
      seconds: round3(tracked[index].seconds),
      bpm: round3(bpmNow),
    });
  }

  return {
    points,
    bpm: points[0].bpm,
    confidence: base.confidence,
    firstBeatSeconds: round3(Math.max(0, tracked[0].seconds)),
    beatCount: tracked.length,
    changes: points.length > 1,
  };
}

export function monoFromBuffer(buffer: AudioBuffer): Float32Array {
  const channels = buffer.numberOfChannels;
  const out = new Float32Array(buffer.length);
  for (let channel = 0; channel < channels; channel++) {
    const data = buffer.getChannelData(channel);
    for (let i = 0; i < data.length; i++) out[i] += data[i] / channels;
  }
  return out;
}
