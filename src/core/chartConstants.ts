import type { PhraseKind } from "./types";

export const PHRASE_BY_ID: Record<number, PhraseKind> = {
  2: "starpower",
  64: "fill",
  65: "roll1",
  66: "roll2",
};

export const PHRASE_ID_BY_KIND: Record<PhraseKind, number> = {
  starpower: 2,
  fill: 64,
  roll1: 65,
  roll2: 66,
};

export const PHRASE_LABELS: Record<PhraseKind, string> = {
  starpower: "Star power",
  fill: "Drum fill",
  roll1: "Roll (1 lane)",
  roll2: "Roll (2 lanes)",
};

export const SNAP_DIVISIONS = [4, 8, 12, 16, 24, 32, 48, 64] as const;

export const SNAP_LABELS: Record<number, string> = {
  4: "1/4",
  8: "1/8",
  12: "1/8T",
  16: "1/16",
  24: "1/16T",
  32: "1/32",
  48: "1/32T",
  64: "1/64",
};
