import { snapTicks } from "./timing";

export interface PlaceableNote {
  tick: number;
  type: number;
  length: number;
}

export function laneOccupied(
  notes: readonly PlaceableNote[],
  tick: number,
  type: number,
): boolean {
  return notes.some(
    (note) =>
      note.type === type &&
      tick >= note.tick &&
      tick < note.tick + Math.max(1, note.length),
  );
}

export function findPlacementTick(
  rawTick: number,
  resolution: number,
  snap: number,
  notes: readonly PlaceableNote[],
  type: number,
): number | null {
  const raw = Math.max(0, rawTick);
  let step = Math.max(1, snapTicks(resolution, snap));
  for (;;) {
    const tick = Math.max(0, Math.round(raw / step) * step);
    if (!laneOccupied(notes, tick, type)) return tick;
    if (step <= 1) {
      for (let distance = 1; distance <= 3; distance++) {
        for (const candidate of [raw - distance, raw + distance]) {
          const freeTick = Math.max(0, Math.round(candidate));
          if (!laneOccupied(notes, freeTick, type)) return freeTick;
        }
      }
      return null;
    }
    step = Math.max(1, Math.floor(step / 2));
  }
}
