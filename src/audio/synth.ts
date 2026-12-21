import type { Chart, Difficulty, InstrumentId, Track } from "../core/types";
import {
  PRO_KEYS_MAX_KEY,
  VOCAL_MAX_PITCH,
  VOCAL_MIN_PITCH,
  isVocalPartInstrument,
} from "../core/types";
import type { Timing } from "../core/timing";

export type SynthVoice = "guitar" | "piano" | "vocal" | "drums";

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
const GUIDE_DIFFICULTY_ORDER: Difficulty[] = ["Expert", "Hard", "Medium", "Easy"];

function midiFrequency(pitch: number): number {
  return 440 * 2 ** ((pitch - 69) / 12);
}

function pianoFrequency(lane: number): number {
  return midiFrequency(48 + Math.min(PRO_KEYS_MAX_KEY, Math.max(0, Math.round(lane))));
}

function vocalFrequency(lane: number): number {
  const offset = Math.min(
    VOCAL_MAX_PITCH - VOCAL_MIN_PITCH,
    Math.max(0, Math.round(lane)),
  );
  return midiFrequency(VOCAL_MIN_PITCH + offset);
}

export function buildChartSynthEvents(chart: Chart, timing: Timing): SynthEvent[] {
  const events: SynthEvent[] = [];
  const offset = chart.meta.offset;
  const chosen = new Map<InstrumentId, Track>();
  for (const track of chart.tracks) {
    if (!track.notes.length) continue;
    const existing = chosen.get(track.instrument);
    if (
      !existing ||
      GUIDE_DIFFICULTY_ORDER.indexOf(track.difficulty) <
        GUIDE_DIFFICULTY_ORDER.indexOf(existing.difficulty)
    ) {
      chosen.set(track.instrument, track);
    }
  }
  for (const track of chosen.values()) {
    const voice: SynthVoice =
      track.instrument === "drums"
        ? "drums"
        : track.instrument === "proKeys"
          ? "piano"
          : isVocalPartInstrument(track.instrument)
            ? "vocal"
            : "guitar";
    const maxLane =
      voice === "piano"
        ? PRO_KEYS_MAX_KEY
        : voice === "vocal"
          ? VOCAL_MAX_PITCH - VOCAL_MIN_PITCH
          : null;
    for (const note of track.notes) {
      if (maxLane != null && (note.type < 0 || note.type > maxLane)) continue;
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

function schedulePiano(
  ctx: AudioContext,
  destination: AudioNode,
  frequency: number,
  when: number,
  hold: number,
  volume: number,
): void {
  const partials = [
    { ratio: 1, gain: 0.5 },
    { ratio: 2, gain: 0.24 },
    { ratio: 3, gain: 0.13 },
    { ratio: 4, gain: 0.08 },
    { ratio: 6, gain: 0.04 },
  ];
  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.setValueAtTime(Math.min(8000, Math.max(1600, frequency * 12)), when);
  filter.Q.value = 0.4;

  const gain = ctx.createGain();
  const peak = 0.17 * volume;
  const sustain = 0.055 * volume;
  const decayEnd = when + Math.min(hold, 0.8);
  gain.gain.setValueAtTime(0.0001, when);
  gain.gain.exponentialRampToValueAtTime(peak, when + 0.006);
  gain.gain.exponentialRampToValueAtTime(sustain, decayEnd);
  if (hold > 0.8) gain.gain.setValueAtTime(sustain, when + hold);
  gain.gain.exponentialRampToValueAtTime(0.0001, when + hold + 0.18);
  gain.connect(destination);

  for (const partial of partials) {
    const osc = ctx.createOscillator();
    const mix = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(Math.min(16000, frequency * partial.ratio), when);
    mix.gain.value = partial.gain;
    osc.connect(mix);
    mix.connect(filter);
    osc.start(when);
    osc.stop(when + hold + 0.22);
  }
  filter.connect(gain);
}

function scheduleVocal(
  ctx: AudioContext,
  destination: AudioNode,
  frequency: number,
  when: number,
  hold: number,
  volume: number,
): void {
  const osc = ctx.createOscillator();
  osc.type = "sawtooth";
  osc.frequency.setValueAtTime(frequency, when);
  const body = ctx.createOscillator();
  body.type = "triangle";
  body.frequency.setValueAtTime(frequency, when);

  const lfo = ctx.createOscillator();
  lfo.frequency.setValueAtTime(5.4, when);
  const lfoGain = ctx.createGain();
  lfoGain.gain.setValueAtTime(0, when);
  lfoGain.gain.linearRampToValueAtTime(8, when + Math.min(0.4, hold));
  lfo.connect(lfoGain);
  lfoGain.connect(osc.detune);
  lfoGain.connect(body.detune);

  const gain = ctx.createGain();
  const attackEnd = when + Math.min(0.05, hold * 0.4);
  const peak = 0.26 * volume;
  const sustain = 0.16 * volume;
  const decayEnd = when + Math.min(hold, 0.34);
  gain.gain.setValueAtTime(0.0001, when);
  gain.gain.exponentialRampToValueAtTime(peak, attackEnd);
  gain.gain.exponentialRampToValueAtTime(sustain, decayEnd);
  if (hold > 0.34) gain.gain.setValueAtTime(sustain, when + hold);
  gain.gain.exponentialRampToValueAtTime(0.0001, when + hold + 0.09);
  gain.connect(destination);

  const formants = [
    { freq: 730, q: 4.5, gain: 0.55 },
    { freq: 1090, q: 5.5, gain: 0.34 },
    { freq: 2440, q: 7, gain: 0.15 },
  ];
  for (const formant of formants) {
    const band = ctx.createBiquadFilter();
    band.type = "bandpass";
    band.frequency.setValueAtTime(formant.freq, when);
    band.Q.value = formant.q;
    const mix = ctx.createGain();
    mix.gain.value = formant.gain;
    osc.connect(band);
    band.connect(mix);
    mix.connect(gain);
  }
  const bodyMix = ctx.createGain();
  bodyMix.gain.value = 0.32;
  body.connect(bodyMix);
  bodyMix.connect(gain);

  osc.start(when);
  body.start(when);
  lfo.start(when);
  osc.stop(when + hold + 0.12);
  body.stop(when + hold + 0.12);
  lfo.stop(when + hold + 0.12);
}

export function scheduleVoice(
  ctx: AudioContext,
  destination: AudioNode,
  event: SynthEvent,
  when: number,
  rate: number,
  volume: number,
): void {
  if (event.voice === "piano") {
    const hold = Math.max(0.18, Math.min(12, event.length > 0 ? event.length / rate : 0.42));
    schedulePiano(ctx, destination, pianoFrequency(event.lane), when, hold, volume);
    return;
  }
  if (event.voice === "vocal") {
    const hold = Math.max(0.18, Math.min(12, event.length > 0 ? event.length / rate : 0.24));
    scheduleVocal(ctx, destination, vocalFrequency(event.lane), when, hold, volume);
    return;
  }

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
  osc.type = "triangle";
  osc.frequency.setValueAtTime(frequencyFor(event.lane), when);
  gain.gain.setValueAtTime(0.0001, when);
  gain.gain.exponentialRampToValueAtTime(0.16 * volume, when + 0.006);
  gain.gain.exponentialRampToValueAtTime(0.0001, when + span);
  osc.connect(gain);
  gain.connect(destination);
  osc.start(when);
  osc.stop(when + span + 0.02);
}
