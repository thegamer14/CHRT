import type { BpmPoint, Chart, TimeSigPoint } from "./types";

export const DEFAULT_RESOLUTION = 192;

export interface TimingSegment {
  tick: number;
  time: number;
  secondsPerTick: number;
  bpm: number;
}

export function normalizeBpms(bpms: BpmPoint[]): BpmPoint[] {
  const sorted = [...bpms]
    .filter((b) => Number.isFinite(b.tick) && Number.isFinite(b.bpm) && b.bpm > 0)
    .sort((a, b) => a.tick - b.tick);
  const out: BpmPoint[] = [];
  for (const point of sorted) {
    const prev = out[out.length - 1];
    if (prev && prev.tick === point.tick) out[out.length - 1] = point;
    else out.push(point);
  }
  if (out.length === 0 || out[0].tick > 0) out.unshift({ tick: 0, bpm: out[0]?.bpm ?? 120 });
  return out;
}

export function normalizeTimeSigs(sigs: TimeSigPoint[]): TimeSigPoint[] {
  const sorted = [...sigs]
    .filter((s) => Number.isFinite(s.tick) && s.numerator > 0 && s.denominator > 0)
    .sort((a, b) => a.tick - b.tick);
  const out: TimeSigPoint[] = [];
  for (const point of sorted) {
    const prev = out[out.length - 1];
    if (prev && prev.tick === point.tick) out[out.length - 1] = point;
    else out.push(point);
  }
  if (out.length === 0 || out[0].tick > 0) {
    out.unshift({ tick: 0, numerator: out[0]?.numerator ?? 4, denominator: out[0]?.denominator ?? 4 });
  }
  return out;
}

export class Timing {
  readonly resolution: number;
  readonly segments: TimingSegment[];
  readonly bpms: BpmPoint[];
  readonly timeSigs: TimeSigPoint[];

  constructor(resolution: number, bpms: BpmPoint[], timeSigs: TimeSigPoint[]) {
    this.resolution = resolution > 0 ? resolution : DEFAULT_RESOLUTION;
    this.bpms = normalizeBpms(bpms);
    this.timeSigs = normalizeTimeSigs(timeSigs);

    const segments: TimingSegment[] = [];
    let time = 0;
    let prevTick = this.bpms[0].tick;
    let prevBpm = this.bpms[0].bpm;
    for (const point of this.bpms) {
      time += (point.tick - prevTick) * (60 / (prevBpm * this.resolution));
      segments.push({
        tick: point.tick,
        time,
        secondsPerTick: 60 / (point.bpm * this.resolution),
        bpm: point.bpm,
      });
      prevTick = point.tick;
      prevBpm = point.bpm;
    }
    this.segments = segments;
  }

  static fromChart(chart: Chart): Timing {
    return new Timing(chart.resolution, chart.bpms, chart.timeSigs);
  }

  secondsAtTick(tick: number): number {
    if (tick <= this.segments[0].tick) {
      return this.segments[0].time + (tick - this.segments[0].tick) * this.segments[0].secondsPerTick;
    }
    const seg = this.segments[this.segmentIndexAtTick(tick)];
    return seg.time + (tick - seg.tick) * seg.secondsPerTick;
  }

  tickAtSeconds(seconds: number): number {
    if (seconds <= this.segments[0].time) {
      return this.segments[0].tick + (seconds - this.segments[0].time) / this.segments[0].secondsPerTick;
    }
    let lo = 0;
    let hi = this.segments.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.segments[mid].time <= seconds) lo = mid;
      else hi = mid - 1;
    }
    const seg = this.segments[lo];
    return seg.tick + (seconds - seg.time) / seg.secondsPerTick;
  }

  private segmentIndexAtTick(tick: number): number {
    let lo = 0;
    let hi = this.segments.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.segments[mid].tick <= tick) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  bpmAtTick(tick: number): number {
    return this.segments[this.segmentIndexAtTick(tick)].bpm;
  }

  tickToBeat(tick: number): number {
    return tick / this.resolution;
  }

  beatToTick(beat: number): number {
    return beat * this.resolution;
  }

  ticksPerBeat(): number {
    return this.resolution;
  }

  timeSigAtTick(tick: number): TimeSigPoint {
    let found = this.timeSigs[0];
    for (const sig of this.timeSigs) {
      if (sig.tick <= tick) found = sig;
      else break;
    }
    return found;
  }

  ticksPerMeasure(tick: number): number {
    const sig = this.timeSigAtTick(tick);
    return (sig.numerator * 4 * this.resolution) / sig.denominator;
  }

  measures(fromTick: number, toTick: number, maxLines = 4000): { tick: number; number: number }[] {
    const out: { tick: number; number: number }[] = [];
    const sigs = this.timeSigs;
    let measureNumber = 1;
    for (let i = 0; i < sigs.length; i++) {
      const start = sigs[i].tick;
      const end = i + 1 < sigs.length ? sigs[i + 1].tick : Number.POSITIVE_INFINITY;
      const measureTicks = this.ticksPerMeasure(start);
      if (!Number.isFinite(measureTicks) || measureTicks <= 0) continue;
      let tick = start;
      while (tick < end && tick <= toTick) {
        if (tick >= fromTick && tick <= toTick) out.push({ tick, number: measureNumber });
        measureNumber += 1;
        tick += measureTicks;
        if (out.length > maxLines) return out;
      }
      if (tick > toTick) return out;
    }
    return out;
  }

  positionLabel(tick: number): string {
    const sigs = this.timeSigs;
    let measureNumber = 1;
    for (let i = 0; i < sigs.length; i++) {
      const start = sigs[i].tick;
      const end = i + 1 < sigs.length ? sigs[i + 1].tick : Number.POSITIVE_INFINITY;
      const measureTicks = this.ticksPerMeasure(start);
      if (tick < end) {
        const offset = tick - start;
        const bar = Math.floor(offset / measureTicks);
        const inBar = offset - bar * measureTicks;
        const beatTicks = (4 * this.resolution) / sigs[i].denominator;
        const beat = Math.floor(inBar / beatTicks) + 1;
        const sub = (inBar % beatTicks) / beatTicks;
        return `${measureNumber + bar}.${beat}${sub > 0.001 ? `.${Math.round(sub * 100)}` : ""}`;
      }
      measureNumber += Math.max(1, Math.round((end - start) / measureTicks));
    }
    return "1.1";
  }
}

export function snapTicks(resolution: number, denominator: number): number {
  const raw = (resolution * 4) / denominator;
  return Math.max(1, Math.round(raw));
}

export function snapTick(tick: number, resolution: number, denominator: number): number {
  const step = snapTicks(resolution, denominator);
  return Math.round(tick / step) * step;
}

export function floorTick(tick: number, resolution: number, denominator: number): number {
  const step = snapTicks(resolution, denominator);
  return Math.floor(tick / step) * step;
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds)) return "0:00.000";
  const sign = seconds < 0 ? "-" : "";
  const abs = Math.abs(seconds);
  const minutes = Math.floor(abs / 60);
  const secs = Math.floor(abs % 60);
  const ms = Math.floor((abs - Math.floor(abs)) * 1000);
  return `${sign}${minutes}:${secs.toString().padStart(2, "0")}.${ms.toString().padStart(3, "0")}`;
}

export function formatBpm(bpm: number): string {
  return Number.isInteger(bpm) ? String(bpm) : bpm.toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
}
