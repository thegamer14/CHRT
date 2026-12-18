
export interface StfsFile {
  name: string;
  data: Uint8Array;
}

export interface StfsPackage {
  kind: "CON" | "PIRS" | "LIVE";
  files: StfsFile[];
  warnings: string[];
}

const BLOCK = 0x1000;
const TABLE_OFFSET = 0xc000;
const MAGICS = ["CON ", "PIRS", "LIVE"];

export function isStfsPackage(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  const magic = latin1(bytes, 0, 4);
  return MAGICS.includes(magic);
}

function latin1(bytes: Uint8Array, start: number, end: number): string {
  let out = "";
  for (let i = start; i < end; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

function u24(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
}

interface TableEntry {
  name: string;
  directory: boolean;
  blocks: number;
  start: number;
}

function findTable(bytes: Uint8Array): number | null {
  const candidates = [TABLE_OFFSET];
  for (let offset = 0x5000; offset < TABLE_OFFSET && offset + BLOCK <= bytes.length; offset += BLOCK) {
    candidates.push(offset);
  }
  for (const offset of candidates) {
    if (looksLikeTable(bytes, offset)) return offset;
  }
  return null;
}

function looksLikeTable(bytes: Uint8Array, offset: number): boolean {
  if (offset + 0x40 > bytes.length) return false;
  const first = readEntry(bytes, offset);
  if (!first) return false;
  if (!first.directory) return false;
  return isPlausibleName(first.name);
}

function isPlausibleName(name: string): boolean {
  if (!name.length || name.length > 0x28) return false;
  return /^[\w\-. ()\\/]+$/.test(name);
}

function readEntry(bytes: Uint8Array, offset: number): TableEntry | null {
  if (offset + 0x40 > bytes.length) return null;
  let end = offset;
  while (end < offset + 0x28 && bytes[end] !== 0) end += 1;
  const name = latin1(bytes, offset, end);
  if (!name.length) return null;
  const flags = bytes[offset + 0x28];
  const length = flags & 0x3f;
  if (length && length !== name.length) return null;
  return {
    name,
    directory: (flags & 0x80) !== 0,
    blocks: u24(bytes, offset + 0x29),
    start: u24(bytes, offset + 0x2f),
  };
}

function realLength(name: string, data: Uint8Array): number {
  const lower = name.toLowerCase();
  if (lower.endsWith(".mid") || lower.endsWith(".midi")) {
    const end = midiEnd(data);
    if (end > 0) return end;
  }
  if (lower.endsWith(".png")) {
    const end = pngEnd(data);
    if (end > 0) return end;
  }
  if (lower.endsWith(".dta") || lower.endsWith(".txt") || lower.endsWith(".ini")) {
    let end = data.length;
    while (end > 0 && (data[end - 1] === 0 || data[end - 1] === 0x20 || data[end - 1] === 0x0a || data[end - 1] === 0x0d)) {
      end -= 1;
    }
    return end;
  }
  return data.length;
}

function midiEnd(data: Uint8Array): number {
  if (data.length < 14 || latin1(data, 0, 4) !== "MThd") return 0;
  const headerLength =
    (data[4] << 24) | (data[5] << 16) | (data[6] << 8) | data[7];
  let offset = 8 + headerLength;
  while (offset + 8 <= data.length && latin1(data, offset, offset + 4) === "MTrk") {
    const length =
      ((data[offset + 4] << 24) | (data[offset + 5] << 16) | (data[offset + 6] << 8) | data[offset + 7]) >>> 0;
    offset += 8 + length;
  }
  return offset <= data.length ? offset : 0;
}

function pngEnd(data: Uint8Array): number {
  if (data.length < 8 || data[0] !== 0x89 || latin1(data, 1, 4) !== "PNG") return 0;
  let offset = 8;
  while (offset + 12 <= data.length) {
    const length =
      ((data[offset] << 24) | (data[offset + 1] << 16) | (data[offset + 2] << 8) | data[offset + 3]) >>> 0;
    const type = latin1(data, offset + 4, offset + 8);
    offset += 12 + length;
    if (type === "IEND") return Math.min(offset, data.length);
  }
  return 0;
}

export function readStfsPackage(bytes: Uint8Array): StfsPackage {
  const magic = latin1(bytes, 0, 4);
  if (!MAGICS.includes(magic)) {
    throw new Error("That file is not an STFS package (no CON / PIRS / LIVE header).");
  }
  const table = findTable(bytes);
  if (table === null) {
    throw new Error("The package table could not be read — the file may be truncated or protected.");
  }

  const entries: TableEntry[] = [];
  for (let index = 0; index < 512; index++) {
    const entry = readEntry(bytes, table + index * 0x40);
    if (!entry) break;
    entries.push(entry);
  }

  const files: StfsFile[] = [];
  const warnings: string[] = [];
  for (const entry of entries) {
    if (entry.directory) continue;
    if (!entry.blocks) {
      warnings.push(`${entry.name} is empty.`);
      continue;
    }
    const offset = table + entry.start * BLOCK;
    const end = offset + entry.blocks * BLOCK;
    if (offset < 0 || end > bytes.length) {
      warnings.push(`${entry.name} runs past the end of the package and was skipped.`);
      continue;
    }
    const raw = bytes.subarray(offset, end);
    const length = realLength(entry.name, raw);
    if (!length) {
      warnings.push(`${entry.name} did not parse and was skipped.`);
      continue;
    }
    files.push({ name: entry.name, data: raw.subarray(0, length) });
  }

  if (!files.length) {
    throw new Error("The package opened, but no readable files were found inside it.");
  }

  return { kind: magic.trim() as StfsPackage["kind"], files, warnings };
}

export function readSongDta(text: string): { name: string | null; artist: string | null } {
  const grab = (key: string): string | null => {
    const pattern = new RegExp(`['"]${key}['"]\\s+["']([^"']*)["']`, "i");
    const match = pattern.exec(text);
    return match ? match[1].trim() : null;
  };
  return { name: grab("name"), artist: grab("artist") };
}
