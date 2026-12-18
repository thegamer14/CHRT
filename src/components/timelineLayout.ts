import type { InstrumentDef } from "../core/types";

export const WAVE_H = 96;
export const RULER_H = 26;
export const SECTION_H = 20;
export const PHRASE_H = 14;
export const LANE_H = 26;
export const OPEN_H = 18;
export const LYRICS_H = 168;

export const TOP_BAND_H = WAVE_H + RULER_H + SECTION_H + PHRASE_H;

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
  if (!instrument.hasNotes) return TOP_BAND_H + LYRICS_H;
  return TOP_BAND_H + instrument.lanes.length * LANE_H + (instrument.openType != null ? OPEN_H : 0);
}

export function rowForType(rows: RowInfo[], type: number): RowInfo | undefined {
  return rows.find((row) => row.type === type);
}
