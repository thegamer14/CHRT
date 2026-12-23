import { scheduleVoice, type SynthEvent } from "./synth";

export interface PeakLevel {
  bucket: number;
  min: Float32Array;
  max: Float32Array;
}

const BASE_BUCKET = 128;

export class AudioEngine {
  ctx: AudioContext | null = null;
  buffer: AudioBuffer | null = null;
  peaks: PeakLevel[] = [];
  name = "";
  duration = 0;
  playing = false;
  volume = 0.85;
  rate = 1;

  private source: AudioBufferSourceNode | null = null;
  private gain: GainNode | null = null;
  private startedAtCtxTime = 0;
  private startOffset = 0;
  private mode: "audio" | "guide" | null = null;
  private guideEvents: SynthEvent[] = [];
  private guideCursor = 0;
  private guideTimer: number | null = null;

  private context(): AudioContext {
    if (!this.ctx) {
      const Ctor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new Ctor();
    }
    return this.ctx;
  }

  private applyBuffer(buffer: AudioBuffer, name: string): void {
    this.buffer = buffer;
    this.duration = buffer.duration;
    this.name = name;
    this.peaks = buildPeaks(buffer);
    this.startOffset = 0;
    this.playing = false;
  }

  async load(blob: Blob, name: string): Promise<void> {
    const ctx = this.context();
    const arrayBuffer = await blob.arrayBuffer();
    const buffer = await ctx.decodeAudioData(arrayBuffer);
    this.applyBuffer(buffer, name);
  }

  async loadStems(blobs: Blob[], name: string): Promise<void> {
    const ctx = this.context();
    if (!blobs.length) throw new Error("No audio files to load.");
    const channels = 2;
    const mixedChannels: Float32Array[] = [];
    let length = 0;
    let sampleRate = 0;
    for (const blob of blobs) {
      const buffer = await ctx.decodeAudioData(await blob.arrayBuffer());
      if (!sampleRate) {
        sampleRate = buffer.sampleRate;
        length = buffer.length;
        for (let ch = 0; ch < channels; ch++) mixedChannels.push(new Float32Array(length));
      } else if (buffer.length > length) {
        for (let ch = 0; ch < channels; ch++) {
          const grown = new Float32Array(buffer.length);
          grown.set(mixedChannels[ch]);
          mixedChannels[ch] = grown;
        }
        length = buffer.length;
      }
      for (let ch = 0; ch < channels; ch++) {
        const source = buffer.getChannelData(Math.min(ch, buffer.numberOfChannels - 1));
        const target = mixedChannels[ch];
        for (let i = 0; i < source.length; i++) target[i] += source[i];
      }
    }
    const mixed = ctx.createBuffer(channels, length, sampleRate);
    for (let ch = 0; ch < channels; ch++) mixed.getChannelData(ch).set(mixedChannels[ch]);
    this.applyBuffer(mixed, name);
  }

  async resume(): Promise<void> {
    const ctx = this.context();
    if (ctx.state === "suspended") await ctx.resume();
  }

  play(fromSeconds?: number): void {
    if (!this.buffer) return;
    const ctx = this.context();
    void ctx.resume();
    this.stopGuide();
    this.stopSource();

    const offset = Math.min(
      Math.max(0, fromSeconds ?? this.startOffset),
      Math.max(0, this.duration - 0.01),
    );
    const source = ctx.createBufferSource();
    source.buffer = this.buffer;
    source.playbackRate.value = this.rate;

    const gain = this.gain ?? ctx.createGain();
    gain.gain.value = this.volume;
    source.connect(gain);
    gain.connect(ctx.destination);

    source.onended = () => {
      if (this.source === source) {
        this.playing = false;
        this.startOffset = this.duration;
      }
    };

    source.start(0, offset);
    this.source = source;
    this.gain = gain;
    this.startedAtCtxTime = ctx.currentTime;
    this.startOffset = offset;
    this.playing = true;
    this.mode = "audio";
  }

  playGuide(events: SynthEvent[], duration: number, fromSeconds?: number): void {
    const ctx = this.context();
    void ctx.resume();
    this.stopSource();
    this.stopGuide();
    this.buffer = null;
    this.peaks = [];
    this.duration = Math.max(1, duration);
    this.guideEvents = events;
    this.mode = "guide";
    this.playing = true;
    this.startOffset = Math.min(Math.max(0, fromSeconds ?? 0), Math.max(0, this.duration - 0.01));
    this.startedAtCtxTime = ctx.currentTime;
    this.guideCursor = this.firstEventAfter(this.startOffset);

    const gain = this.gain ?? ctx.createGain();
    gain.gain.value = this.volume;
    gain.connect(ctx.destination);
    this.gain = gain;

    this.scheduleGuideWindow();
    this.guideTimer = window.setInterval(() => this.scheduleGuideWindow(), 120);
  }

  private firstEventAfter(seconds: number): number {
    for (let i = 0; i < this.guideEvents.length; i++) {
      if (this.guideEvents[i].time >= seconds - 0.001) return i;
    }
    return this.guideEvents.length;
  }

  private scheduleGuideWindow(): void {
    const ctx = this.ctx;
    const gain = this.gain;
    if (!ctx || !gain || !this.playing || this.mode !== "guide") return;
    const position = this.position;
    const horizon = position + 1.5;
    const now = ctx.currentTime;
    while (
      this.guideCursor < this.guideEvents.length &&
      this.guideEvents[this.guideCursor].time <= horizon
    ) {
      const event = this.guideEvents[this.guideCursor++];
      if (event.time < position - 0.05) continue;
      scheduleVoice(ctx, gain, event, now + (event.time - position) / this.rate, this.rate, 1);
    }
    if (position >= this.duration - 0.01) {
      this.playing = false;
      this.startOffset = this.duration;
      this.stopGuide();
    }
  }

  private stopGuide(clear = false): void {
    if (this.guideTimer != null) {
      window.clearInterval(this.guideTimer);
      this.guideTimer = null;
    }
    this.guideCursor = 0;
    if (clear) this.guideEvents = [];
  }

  pause(): void {
    if (!this.playing) return;
    this.startOffset = this.position;
    this.playing = false;
    this.stopSource();
    this.stopGuide();
  }

  stop(): void {
    this.playing = false;
    this.stopSource();
    this.stopGuide(true);
    this.startOffset = 0;
    this.mode = null;
  }

  seek(seconds: number): void {
    const clamped = Math.min(Math.max(0, seconds), this.duration);
    if (this.playing) {
      if (this.mode === "guide") this.playGuide(this.guideEvents, this.duration, clamped);
      else this.play(clamped);
    } else {
      this.startOffset = clamped;
    }
  }

  get position(): number {
    if (!this.playing || !this.ctx) return this.startOffset;
    const elapsed = (this.ctx.currentTime - this.startedAtCtxTime) * this.rate;
    return Math.min(this.duration, Math.max(0, this.startOffset + elapsed));
  }

  setVolume(value: number): void {
    this.volume = Math.min(1, Math.max(0, value));
    if (this.gain) this.gain.gain.value = this.volume;
  }

  setRate(value: number): void {
    const previous = this.rate;
    this.rate = value;
    if (!this.playing || previous === value) return;
    if (this.mode === "guide") this.playGuide(this.guideEvents, this.duration, this.position);
    else this.play(this.position);
  }

  private stopSource(): void {
    if (this.source) {
      this.source.onended = null;
      try {
        this.source.stop();
      } catch {
      }
      this.source.disconnect();
      this.source = null;
    }
  }

  dispose(): void {
    this.stopSource();
    this.stopGuide(true);
    void this.ctx?.close();
    this.ctx = null;
    this.buffer = null;
    this.peaks = [];
    this.duration = 0;
    this.name = "";
    this.mode = null;
  }
}

export function buildPeaks(buffer: AudioBuffer): PeakLevel[] {
  const channelCount = Math.min(2, buffer.numberOfChannels);
  const length = buffer.length;
  const levels: PeakLevel[] = [];

  let bucket = BASE_BUCKET;
  let min = new Float32Array(Math.ceil(length / bucket));
  let max = new Float32Array(min.length);

  const channels: Float32Array[] = [];
  for (let c = 0; c < channelCount; c++) channels.push(buffer.getChannelData(c));

  for (let i = 0; i < min.length; i++) {
    const start = i * bucket;
    const end = Math.min(length, start + bucket);
    let lo = 1;
    let hi = -1;
    for (let s = start; s < end; s++) {
      let value = 0;
      for (const data of channels) value += data[s];
      value /= channels.length;
      if (value < lo) lo = value;
      if (value > hi) hi = value;
    }
    if (hi < lo) {
      lo = 0;
      hi = 0;
    }
    min[i] = lo;
    max[i] = hi;
  }
  levels.push({ bucket, min, max });

  while (min.length > 2048) {
    const nextLen = Math.ceil(min.length / 2);
    const nextMin = new Float32Array(nextLen);
    const nextMax = new Float32Array(nextLen);
    for (let i = 0; i < nextLen; i++) {
      const a = i * 2;
      const b = Math.min(min.length - 1, a + 1);
      nextMin[i] = Math.min(min[a], min[b]);
      nextMax[i] = Math.max(max[a], max[b]);
    }
    bucket *= 2;
    min = nextMin;
    max = nextMax;
    levels.push({ bucket, min, max });
  }

  return levels;
}

export function pickPeakLevel(levels: PeakLevel[], samplesPerPixel: number): PeakLevel | null {
  if (!levels.length) return null;
  let chosen = levels[0];
  for (const level of levels) {
    if (level.bucket <= samplesPerPixel) chosen = level;
    else break;
  }
  return chosen;
}
