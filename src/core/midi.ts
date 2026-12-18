
export interface MidiTab {
  string: number;
  fret: number;
  openPitch: number;
}

export interface MidiNote {
  startTick: number;
  endTick: number;
  pitch: number;
  velocity: number;
  channel: number;
  tab?: MidiTab;
}

export interface MidiTrack {
  index: number;
  name: string;
  notes: MidiNote[];
  programs: Set<number>;
  texts: MidiTextEvent[];
}

export interface MidiTextEvent {
  tick: number;
  text: string;
  kind: "text" | "lyric";
}

export interface MidiTempo {
  tick: number;
  usPerQuarter: number;
}

export interface MidiTimeSig {
  tick: number;
  numerator: number;
  denominator: number;
}

export interface MidiFile {
  ppq: number;
  tempos: MidiTempo[];
  timeSigs: MidiTimeSig[];
  tracks: MidiTrack[];
}

class Reader {
  view: DataView;
  pos = 0;

  constructor(buffer: ArrayBuffer) {
    this.view = new DataView(buffer);
  }

  get length(): number {
    return this.view.byteLength;
  }

  u8(): number {
    return this.view.getUint8(this.pos++);
  }

  u16(): number {
    const value = this.view.getUint16(this.pos);
    this.pos += 2;
    return value;
  }

  u32(): number {
    const value = this.view.getUint32(this.pos);
    this.pos += 4;
    return value;
  }

  str(length: number): string {
    let out = "";
    for (let i = 0; i < length; i++) out += String.fromCharCode(this.u8());
    return out;
  }

  vlq(): number {
    let value = 0;
    for (let i = 0; i < 4; i++) {
      const byte = this.u8();
      value = (value << 7) | (byte & 0x7f);
      if ((byte & 0x80) === 0) break;
    }
    return value;
  }

  skip(length: number) {
    this.pos += length;
  }
}

export function parseMidi(buffer: ArrayBuffer): MidiFile {
  const reader = new Reader(buffer);
  if (reader.length < 14 || reader.str(4) !== "MThd") {
    throw new Error("Not a MIDI file (missing MThd header).");
  }
  const headerLength = reader.u32();
  reader.u16();
  const trackCount = reader.u16();
  const division = reader.u16();
  reader.skip(Math.max(0, headerLength - 6));

  let ppq = 480;
  if (division & 0x8000) {
    const frames = 256 - ((division >> 8) & 0xff);
    const ticksPerFrame = division & 0xff;
    ppq = Math.max(1, frames * ticksPerFrame) * 2;
  } else {
    ppq = division || 480;
  }

  const tempos: MidiTempo[] = [];
  const timeSigs: MidiTimeSig[] = [];
  const tracks: MidiTrack[] = [];

  const trackTotal = Math.min(trackCount, 64);
  for (let index = 0; index < trackTotal && reader.pos < reader.length; index++) {
    if (reader.str(4) !== "MTrk") {
      let found = false;
      while (reader.pos + 4 <= reader.length) {
        if (reader.str(4) === "MTrk") {
          found = true;
          break;
        }
      }
      if (!found) break;
    }
    const trackLength = reader.u32();
    const end = Math.min(reader.length, reader.pos + trackLength);

    const track: MidiTrack = { index, name: "", notes: [], programs: new Set(), texts: [] };
    const open = new Map<string, { startTick: number; velocity: number; pitch: number; channel: number }>();
    let tick = 0;
    let runningStatus = 0;

    while (reader.pos < end) {
      tick += reader.vlq();
      let status = reader.u8();
      if (status < 0x80) {
        if (!runningStatus) break;
        reader.pos -= 1;
        status = runningStatus;
      }
      if (status < 0xf0) runningStatus = status;

      const type = status & 0xf0;
      const channel = status & 0x0f;

      if (status === 0xff) {
        const metaType = reader.u8();
        const length = reader.vlq();
        if (metaType === 0x51 && length === 3) {
          const usPerQuarter = (reader.u8() << 16) | (reader.u8() << 8) | reader.u8();
          if (usPerQuarter > 0) tempos.push({ tick, usPerQuarter });
          reader.skip(length - 3);
        } else if (metaType === 0x58 && length >= 2) {
          const numerator = reader.u8();
          const exponent = reader.u8();
          const denominator = 2 ** exponent;
          if (numerator > 0) timeSigs.push({ tick, numerator, denominator });
          reader.skip(length - 2);
        } else if (metaType === 0x03) {
          let name = "";
          for (let i = 0; i < length; i++) name += String.fromCharCode(reader.u8());
          if (!track.name) track.name = name.trim();
        } else if (metaType === 0x01 || metaType === 0x05) {
          let text = "";
          for (let i = 0; i < length; i++) text += String.fromCharCode(reader.u8());
          if (text) {
            track.texts.push({ tick, text, kind: metaType === 0x05 ? "lyric" : "text" });
          }
        } else {
          if (metaType === 0x2f) {
            reader.skip(length);
            break;
          }
          reader.skip(length);
        }
        continue;
      }

      if (status === 0xf0 || status === 0xf7) {
        const length = reader.vlq();
        reader.skip(length);
        continue;
      }

      if (type === 0x90) {
        const pitch = reader.u8();
        const velocity = reader.u8();
        if (velocity > 0) {
          open.set(`${channel}:${pitch}`, { startTick: tick, velocity, pitch, channel });
        } else {
          const key = `${channel}:${pitch}`;
          const note = open.get(key);
          if (note) {
            track.notes.push({
              startTick: note.startTick,
              endTick: tick,
              pitch,
              velocity: note.velocity,
              channel,
            });
            open.delete(key);
          }
        }
      } else if (type === 0x80) {
        const pitch = reader.u8();
        reader.u8();
        const key = `${channel}:${pitch}`;
        const note = open.get(key);
        if (note) {
          track.notes.push({
            startTick: note.startTick,
            endTick: tick,
            pitch,
            velocity: note.velocity,
            channel,
          });
          open.delete(key);
        }
      } else if (type === 0xc0) {
        track.programs.add(reader.u8());
      } else if (type === 0xd0) {
        reader.skip(1);
      } else if (type === 0xa0 || type === 0xb0 || type === 0xe0) {
        reader.skip(2);
      } else {
        break;
      }
    }

    for (const [, note] of open) {
      track.notes.push({
        startTick: note.startTick,
        endTick: Math.max(note.startTick + 1, tick),
        pitch: note.pitch,
        velocity: note.velocity,
        channel: note.channel,
      });
    }
    track.notes.sort((a, b) => a.startTick - b.startTick || a.pitch - b.pitch);
    tracks.push(track);
    reader.pos = end;
  }

  if (!tempos.length) tempos.push({ tick: 0, usPerQuarter: 500000 });
  tempos.sort((a, b) => a.tick - b.tick);
  if (tempos[0].tick > 0) tempos.unshift({ tick: 0, usPerQuarter: tempos[0].usPerQuarter });
  timeSigs.sort((a, b) => a.tick - b.tick);

  return { ppq, tempos, timeSigs, tracks };
}

export function midiTempoToBpm(usPerQuarter: number): number {
  return 60000000 / usPerQuarter;
}

export function midiDurationSeconds(file: MidiFile): number {
  let maxTick = 0;
  for (const track of file.tracks) {
    for (const note of track.notes) maxTick = Math.max(maxTick, note.endTick);
  }
  return tickToSeconds(file.tempos, file.ppq, maxTick);
}

export function tickToSeconds(tempos: MidiTempo[], ppq: number, tick: number): number {
  let seconds = 0;
  let prevTick = tempos[0].tick;
  let prevUs = tempos[0].usPerQuarter;
  for (let i = 1; i < tempos.length; i++) {
    const point = tempos[i];
    if (point.tick >= tick) break;
    seconds += ((point.tick - prevTick) / ppq) * (prevUs / 1e6);
    prevTick = point.tick;
    prevUs = point.usPerQuarter;
  }
  seconds += ((tick - prevTick) / ppq) * (prevUs / 1e6);
  return Math.max(0, seconds);
}
