import type { Chart, Difficulty, InstrumentId, Track } from "../core/types";
import {
  PRO_KEYS_MAX_KEY,
  VOCAL_MAX_PITCH,
  VOCAL_MIN_PITCH,
  isVocalPartInstrument,
} from "../core/types";
import type { Timing } from "../core/timing";

export type SynthVoice = "guitar" | "bass" | "keys" | "piano" | "vocal" | "drums";

export interface SynthEvent {
  time: number;
  length: number;
  voice: SynthVoice;
  lane: number;
  cymbal?: boolean;
}

const FRET_FREQUENCIES = [196, 246.94, 293.66, 349.23, 392];
const OPEN_FREQUENCY = 164.81;
const GHL_LANES = [0, 1, 2, 3, 4, 8];
const BASS_FREQUENCIES = [98, 123.47, 146.83, 174.61, 196];
const BASS_OPEN_FREQUENCY = 82.41;
const KEYS_FREQUENCIES = [261.63, 293.66, 329.63, 392, 440];
const KEYS_OPEN_FREQUENCY = 130.81;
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

function laneFrequency(lane: number, frets: number[], open: number): number {
  if (lane === 7) return open;
  const index = Math.min(frets.length - 1, Math.max(0, Math.round(lane)));
  return frets[index] ?? frets[2];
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
    const instrument = track.instrument;
    const voice: SynthVoice =
      instrument === "drums"
        ? "drums"
        : instrument === "proKeys"
          ? "piano"
          : isVocalPartInstrument(instrument)
            ? "vocal"
            : instrument === "keys"
              ? "keys"
              : instrument === "bass" || instrument === "ghlBass"
                ? "bass"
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
        cymbal: voice === "drums" ? note.cymbal : undefined,
      });
    }
  }
  events.sort((a, b) => a.time - b.time);
  return events;
}

let noiseBuffer: AudioBuffer | null = null;
let distortionCurve: Float32Array<ArrayBuffer> | null = null;

function getNoise(ctx: AudioContext): AudioBuffer {
  if (noiseBuffer && noiseBuffer.sampleRate === ctx.sampleRate) return noiseBuffer;
  const length = Math.floor(ctx.sampleRate * 0.8);
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;
  noiseBuffer = buffer;
  return buffer;
}

function getDistortionCurve(): Float32Array<ArrayBuffer> {
  if (distortionCurve) return distortionCurve;
  const size = 1024;
  const curve = new Float32Array(size);
  for (let i = 0; i < size; i++) {
    const x = (i / (size - 1)) * 2 - 1;
    curve[i] = Math.tanh(x * 3.2);
  }
  distortionCurve = curve;
  return curve;
}

function frequencyFor(lane: number): number {
  if (lane === 7) return OPEN_FREQUENCY;
  const index = GHL_LANES.includes(lane) ? GHL_LANES.indexOf(lane) : lane;
  return FRET_FREQUENCIES[Math.min(4, Math.max(0, index))] ?? FRET_FREQUENCIES[2];
}

function scheduleNoiseHit(
  ctx: AudioContext,
  destination: AudioNode,
  when: number,
  filterType: BiquadFilterType,
  filterFrequency: number,
  q: number,
  peak: number,
  decay: number,
): void {
  const source = ctx.createBufferSource();
  source.buffer = getNoise(ctx);
  const filter = ctx.createBiquadFilter();
  filter.type = filterType;
  filter.frequency.setValueAtTime(filterFrequency, when);
  filter.Q.value = q;
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.0001, when);
  gain.gain.exponentialRampToValueAtTime(Math.max(0.0001, peak), when + 0.004);
  gain.gain.exponentialRampToValueAtTime(0.0001, when + decay);
  source.connect(filter);
  filter.connect(gain);
  gain.connect(destination);
  source.start(when);
  source.stop(when + decay + 0.03);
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

function scheduleGuitar(
  ctx: AudioContext,
  destination: AudioNode,
  frequency: number,
  when: number,
  hold: number,
  volume: number,
): void {
  const shaper = ctx.createWaveShaper();
  shaper.curve = getDistortionCurve();
  shaper.oversample = "2x";
  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.setValueAtTime(Math.min(5200, Math.max(1800, frequency * 14)), when);
  filter.Q.value = 1.2;
  const gain = ctx.createGain();
  const peak = 0.12 * volume;
  const sustain = 0.034 * volume;
  const decayEnd = when + Math.min(hold, 0.55);
  gain.gain.setValueAtTime(0.0001, when);
  gain.gain.exponentialRampToValueAtTime(peak, when + 0.006);
  gain.gain.exponentialRampToValueAtTime(sustain, decayEnd);
  if (hold > 0.55) gain.gain.setValueAtTime(sustain, when + hold);
  gain.gain.exponentialRampToValueAtTime(0.0001, when + hold + 0.12);
  gain.connect(destination);
  shaper.connect(filter);
  filter.connect(gain);

  const mix = ctx.createGain();
  mix.gain.value = 0.42;
  mix.connect(shaper);
  for (const detune of [0, 7]) {
    const osc = ctx.createOscillator();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(frequency, when);
    osc.detune.setValueAtTime(detune, when);
    osc.connect(mix);
    osc.start(when);
    osc.stop(when + hold + 0.16);
  }
  scheduleNoiseHit(ctx, destination, when, "bandpass", 2400, 0.9, 0.045 * volume, 0.045);
}

function scheduleBass(
  ctx: AudioContext,
  destination: AudioNode,
  frequency: number,
  when: number,
  hold: number,
  volume: number,
): void {
  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.setValueAtTime(Math.min(1100, Math.max(420, frequency * 5.5)), when);
  filter.Q.value = 2.2;
  const gain = ctx.createGain();
  const peak = 0.18 * volume;
  const sustain = 0.062 * volume;
  const decayEnd = when + Math.min(hold, 0.45);
  gain.gain.setValueAtTime(0.0001, when);
  gain.gain.exponentialRampToValueAtTime(peak, when + 0.008);
  gain.gain.exponentialRampToValueAtTime(sustain, decayEnd);
  if (hold > 0.45) gain.gain.setValueAtTime(sustain, when + hold);
  gain.gain.exponentialRampToValueAtTime(0.0001, when + hold + 0.1);
  filter.connect(gain);
  gain.connect(destination);

  const saw = ctx.createOscillator();
  saw.type = "sawtooth";
  saw.frequency.setValueAtTime(frequency, when);
  const sawMix = ctx.createGain();
  sawMix.gain.value = 0.5;
  saw.connect(sawMix);
  sawMix.connect(filter);

  const body = ctx.createOscillator();
  body.type = "triangle";
  body.frequency.setValueAtTime(frequency, when);
  const bodyMix = ctx.createGain();
  bodyMix.gain.value = 0.62;
  body.connect(bodyMix);
  bodyMix.connect(gain);

  const sub = ctx.createOscillator();
  sub.type = "sine";
  sub.frequency.setValueAtTime(frequency, when);
  const subMix = ctx.createGain();
  subMix.gain.value = 0.35;
  sub.connect(subMix);
  subMix.connect(gain);

  for (const osc of [saw, body, sub]) {
    osc.start(when);
    osc.stop(when + hold + 0.14);
  }
}

function scheduleKeys(
  ctx: AudioContext,
  destination: AudioNode,
  frequency: number,
  when: number,
  hold: number,
  volume: number,
): void {
  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.setValueAtTime(Math.min(4200, Math.max(1400, frequency * 7)), when);
  filter.Q.value = 0.6;

  const tremolo = ctx.createGain();
  tremolo.gain.setValueAtTime(0.86, when);
  const lfo = ctx.createOscillator();
  lfo.frequency.setValueAtTime(5.2, when);
  const lfoGain = ctx.createGain();
  lfoGain.gain.setValueAtTime(0.14, when);
  lfo.connect(lfoGain);
  lfoGain.connect(tremolo.gain);

  const gain = ctx.createGain();
  const peak = 0.2 * volume;
  const sustain = 0.09 * volume;
  const decayEnd = when + Math.min(hold, 0.25);
  gain.gain.setValueAtTime(0.0001, when);
  gain.gain.exponentialRampToValueAtTime(peak, when + 0.025);
  gain.gain.exponentialRampToValueAtTime(sustain, decayEnd);
  if (hold > 0.25) gain.gain.setValueAtTime(sustain, when + hold);
  gain.gain.exponentialRampToValueAtTime(0.0001, when + hold + 0.12);
  filter.connect(tremolo);
  tremolo.connect(gain);
  gain.connect(destination);

  const partials = [
    { ratio: 1, gain: 0.55, type: "sine" as OscillatorType },
    { ratio: 2, gain: 0.18, type: "sine" as OscillatorType },
    { ratio: 3, gain: 0.1, type: "sine" as OscillatorType },
    { ratio: 4.01, gain: 0.05, type: "triangle" as OscillatorType },
  ];
  for (const partial of partials) {
    const osc = ctx.createOscillator();
    osc.type = partial.type;
    osc.frequency.setValueAtTime(Math.min(16000, frequency * partial.ratio), when);
    const mix = ctx.createGain();
    mix.gain.value = partial.gain;
    osc.connect(mix);
    mix.connect(filter);
    osc.start(when);
    osc.stop(when + hold + 0.16);
  }
  lfo.start(when);
  lfo.stop(when + hold + 0.16);
}

function scheduleDrumTone(
  ctx: AudioContext,
  destination: AudioNode,
  when: number,
  startFrequency: number,
  endFrequency: number,
  sweepTime: number,
  peak: number,
  decay: number,
  type: OscillatorType = "sine",
): void {
  const osc = ctx.createOscillator();
  osc.type = type;
  osc.frequency.setValueAtTime(startFrequency, when);
  osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFrequency), when + Math.max(0.01, sweepTime));
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.0001, when);
  gain.gain.exponentialRampToValueAtTime(Math.max(0.0001, peak), when + 0.004);
  gain.gain.exponentialRampToValueAtTime(0.0001, when + decay);
  osc.connect(gain);
  gain.connect(destination);
  osc.start(when);
  osc.stop(when + decay + 0.03);
}

function scheduleDrums(
  ctx: AudioContext,
  destination: AudioNode,
  lane: number,
  cymbal: boolean | undefined,
  when: number,
  volume: number,
): void {
  const type = lane >= 64 ? lane - 64 : lane;
  if (type === 0) {
    scheduleDrumTone(ctx, destination, when, 150, 46, 0.11, 0.34 * volume, 0.24);
    scheduleNoiseHit(ctx, destination, when, "highpass", 3000, 0.7, 0.04 * volume, 0.015);
    return;
  }
  if (type === 1) {
    scheduleNoiseHit(ctx, destination, when, "bandpass", 1800, 0.8, 0.26 * volume, 0.15);
    scheduleNoiseHit(ctx, destination, when, "highpass", 5200, 0.7, 0.09 * volume, 0.08);
    scheduleDrumTone(ctx, destination, when, 190, 150, 0.06, 0.16 * volume, 0.1, "triangle");
    return;
  }
  if (cymbal === false) {
    const tom =
      type === 2
        ? { from: 185, to: 118, decay: 0.2 }
        : type === 3
          ? { from: 145, to: 92, decay: 0.24 }
          : { from: 105, to: 66, decay: 0.28 };
    scheduleDrumTone(ctx, destination, when, tom.from, tom.to, tom.decay * 0.6, 0.24 * volume, tom.decay);
    scheduleNoiseHit(ctx, destination, when, "bandpass", 260, 1.4, 0.06 * volume, 0.04);
    return;
  }
  if (type === 2) {
    scheduleNoiseHit(ctx, destination, when, "highpass", 7600, 0.8, 0.13 * volume, 0.055);
    return;
  }
  if (type === 3) {
    scheduleNoiseHit(ctx, destination, when, "highpass", 5600, 0.8, 0.085 * volume, 0.34);
    scheduleDrumTone(ctx, destination, when, 5200, 4700, 0.3, 0.025 * volume, 0.24, "square");
    return;
  }
  scheduleNoiseHit(ctx, destination, when, "highpass", 3800, 0.6, 0.12 * volume, 0.7);
  scheduleNoiseHit(ctx, destination, when, "bandpass", 6200, 1.2, 0.055 * volume, 0.5);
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
  if (event.voice === "drums") {
    scheduleDrums(ctx, destination, event.lane, event.cymbal, when, volume);
    return;
  }
  if (event.voice === "guitar") {
    const hold = Math.max(0.18, Math.min(12, event.length > 0 ? event.length / rate : 0.36));
    scheduleGuitar(ctx, destination, frequencyFor(event.lane), when, hold, volume);
    return;
  }
  if (event.voice === "bass") {
    const hold = Math.max(0.18, Math.min(12, event.length > 0 ? event.length / rate : 0.36));
    scheduleBass(ctx, destination, laneFrequency(event.lane, BASS_FREQUENCIES, BASS_OPEN_FREQUENCY), when, hold, volume);
    return;
  }
  const hold = Math.max(0.18, Math.min(12, event.length > 0 ? event.length / rate : 0.34));
  scheduleKeys(ctx, destination, laneFrequency(event.lane, KEYS_FREQUENCIES, KEYS_OPEN_FREQUENCY), when, hold, volume);
}
