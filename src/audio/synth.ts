import type { Chart } from "../core/types";
import { isVocalPartInstrument } from "../core/types";
import type { Timing } from "../core/timing";

export type SynthVoice = "guitar" | "keys" | "drums";

export interface SynthEvent {
  time: number;
  length: number;
  voice: SynthVoice;
  lane: number;
  cymbal?: boolean;
}

const FRET_FREQUENCIES = [196, 246.94, 293.66, 349.23, 392];
const OPEN_FREQUENCY = 164.81;
const GHL_LANES = [0, 1, 2, 3, 4, 5];

export function buildChartSynthEvents(chart: Chart, timing: Timing): SynthEvent[] {
  const events: SynthEvent[] = [];
  const offset = chart.meta.offset;
  for (const track of chart.tracks) {
    if (!track.notes.length) continue;
    if (isVocalPartInstrument(track.instrument)) continue;
    const voice: SynthVoice =
      track.instrument === "drums" ? "drums" : track.instrument === "proKeys" ? "keys" : "guitar";
    for (const note of track.notes) {
      const time = timing.secondsAtTick(note.tick) + offset;
      const length =
        note.length > 0 ? timing.secondsAtTick(note.tick + note.length) - timing.secondsAtTick(note.tick) : 0;
      events.push({
        time,
        length: Math.max(0, length),
        voice,
        lane: note.type,
        cymbal: Boolean(note.cymbal),
      });
    }
  }
  events.sort((a, b) => a.time - b.time);
  return events;
}

let noiseBuffer: AudioBuffer | null = null;

function getNoise(ctx: AudioContext): AudioBuffer {
  if (noiseBuffer && noiseBuffer.sampleRate === ctx.sampleRate) return noiseBuffer;
  const length = Math.floor(ctx.sampleRate * 0.4);
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;
  noiseBuffer = buffer;
  return buffer;
}

function frequencyFor(lane: number): number {
  if (lane === 7) return OPEN_FREQUENCY;
  const index = GHL_LANES.includes(lane) ? GHL_LANES.indexOf(lane) : lane;
  return FRET_FREQUENCIES[Math.min(4, Math.max(0, index))] ?? FRET_FREQUENCIES[2];
}

export function scheduleVoice(
  ctx: AudioContext,
  destination: AudioNode,
  event: SynthEvent,
  when: number,
  rate: number,
  volume: number,
): void {
  const span = event.length > 0 ? Math.min(1.1, Math.max(0.14, event.length / rate)) : 0.16;

  if (event.voice === "drums") {
    const lane = event.lane >= 64 ? event.lane - 64 : event.lane;
    if (lane === 0) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(140, when);
      osc.frequency.exponentialRampToValueAtTime(48, when + 0.12);
      gain.gain.setValueAtTime(0.0001, when);
      gain.gain.exponentialRampToValueAtTime(0.32 * volume, when + 0.005);
      gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.18);
      osc.connect(gain);
      gain.connect(destination);
      osc.start(when);
      osc.stop(when + 0.2);
      return;
    }

    const source = ctx.createBufferSource();
    source.buffer = getNoise(ctx);
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    const isCymbal = event.cymbal || lane >= 2;
    filter.type = isCymbal ? "highpass" : "bandpass";
    filter.frequency.value = isCymbal ? (event.cymbal ? 6500 : 8000) : 1400;
    filter.Q.value = isCymbal ? 0.7 : 1.1;
    const decay = isCymbal ? 0.12 : 0.09;
    gain.gain.setValueAtTime(0.0001, when);
    gain.gain.exponentialRampToValueAtTime((isCymbal ? 0.1 : 0.22) * volume, when + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, when + decay);
    source.connect(filter);
    filter.connect(gain);
    gain.connect(destination);
    source.start(when);
    source.stop(when + decay + 0.02);
    return;
  }

  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  const isKeys = event.voice === "keys";
  osc.type = isKeys ? "sine" : "triangle";
  osc.frequency.setValueAtTime(
    isKeys
      ? 440 * 2 ** ((48 + Math.min(24, Math.max(0, event.lane)) - 69) / 12)
      : frequencyFor(event.lane),
    when,
  );
  gain.gain.setValueAtTime(0.0001, when);
  gain.gain.exponentialRampToValueAtTime(0.16 * volume, when + 0.006);
  gain.gain.exponentialRampToValueAtTime(0.0001, when + span);
  osc.connect(gain);
  gain.connect(destination);
  osc.start(when);
  osc.stop(when + span + 0.02);
}
