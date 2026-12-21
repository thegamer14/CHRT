import type { InstrumentDef } from "../core/types";
import { VOCAL_MAX_PITCH, VOCAL_MIN_PITCH } from "../core/types";

export const WAVE_H = 96;
export const RULER_H = 26;
export const SECTION_H = 20;
export const PHRASE_H = 14;
export const LANE_H = 26;
export const OPEN_H = 18;
export const LYRICS_H = 168;
export const PIANO_H = 208;
export const PIANO_PAD = 8;

export const TOP_BAND_H = WAVE_H + RULER_H + SECTION_H + PHRASE_H;
export const VOCAL_PIANO_TOP = TOP_BAND_H + LYRICS_H;
export const VOCAL_PITCH_COUNT = VOCAL_MAX_PITCH - VOCAL_MIN_PITCH + 1;
export const VOCAL_PIANO_STEP = (PIANO_H - PIANO_PAD * 2) / VOCAL_PITCH_COUNT;

export function vocalPitchCenter(pitch: number): number {
  return VOCAL_PIANO_TOP + PIANO_PAD + (VOCAL_MAX_PITCH - pitch + 0.5) * VOCAL_PIANO_STEP;
}

export function vocalPitchAtY(y: number): number | null {
  if (y < VOCAL_PIANO_TOP + PIANO_PAD || y >= VOCAL_PIANO_TOP + PIANO_H - PIANO_PAD) return null;
  const index = Math.floor((y - VOCAL_PIANO_TOP - PIANO_PAD) / VOCAL_PIANO_STEP);
  if (index < 0 || index >= VOCAL_PITCH_COUNT) return null;
  return VOCAL_MAX_PITCH - index;
}

export function vocalPitchType(pitch: number): number {
  return Math.min(
    VOCAL_MAX_PITCH - VOCAL_MIN_PITCH,
    Math.max(0, Math.round(pitch) - VOCAL_MIN_PITCH),
  );
}

export interface RowInfo {
  laneIndex: number | null;
  type: number;
  label: string;
  color: string;
  height: number;
  top: number;
}

export function buildRows(instrument: InstrumentDef): RowInfo[] {
  const rows: RowInfo[] = [];
  if (!instrument.hasNotes) return rows;
  let top = TOP_BAND_H;
  for (let lane = instrument.lanes.length - 1; lane >= 0; lane--) {
    const def = instrument.lanes[lane];
    rows.push({
      laneIndex: lane,
      type: def.type,
      label: def.name,
      color: def.color,
      height: LANE_H,
      top,
    });
    top += LANE_H;
  }
  if (instrument.openType != null) {
    rows.push({
      laneIndex: null,
      type: instrument.openType,
      label: "Open",
      color: "#c084fc",
      height: OPEN_H,
      top,
    });
  }
  return rows;
}

export function timelineHeight(instrument: InstrumentDef): number {
  if (!instrument.hasNotes) return TOP_BAND_H + LYRICS_H + PIANO_H;
  return TOP_BAND_H + instrument.lanes.length * LANE_H + (instrument.openType != null ? OPEN_H : 0);
}

export function rowForType(rows: RowInfo[], type: number): RowInfo | undefined {
  return rows.find((row) => row.type === type);
}
