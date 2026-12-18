import { deflateSync } from "node:zlib";
import { writeFileSync, mkdirSync } from "node:fs";

const SIZE = 1024;
const px = new Uint8Array(SIZE * SIZE * 4);

const lanes = ["#3ddc60", "#ff4d5a", "#ffd23f", "#3fa9ff", "#ff9330"];

function insideRounded(x, y, left, top, w, h, r) {
  const cx = Math.abs(x - (left + w / 2));
  const cy = Math.abs(y - (top + h / 2));
  const halfW = w / 2;
  const halfH = h / 2;
  if (cx > halfW || cy > halfH) return false;
  const qx = Math.max(cx - (halfW - r), 0);
  const qy = Math.max(cy - (halfH - r), 0);
  return qx * qx + qy * qy <= r * r;
}

for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    const i = (y * SIZE + x) * 4;
    const t = (x + y) / (SIZE * 2);
    let r = Math.round(168 * (1 - t) + 99 * t);
    let g = Math.round(85 * (1 - t) + 102 * t);
    let b = Math.round(247 * (1 - t) + 241 * t);
    let a = 255;
    if (!insideRounded(x, y, 64, 64, SIZE - 128, SIZE - 128, 200)) {
      r = g = b = 0;
      a = 0;
    }
    if (a && Math.abs(x - SIZE * 0.58) < 7 && y > 220 && y < SIZE - 220) {
      r = g = b = 245;
    }
    px[i] = r;
    px[i + 1] = g;
    px[i + 2] = b;
    px[i + 3] = a;
  }
}

lanes.forEach((hex, index) => {
  const [r, g, b] = [1, 3, 5].map((o) => Number.parseInt(hex.slice(o, o + 2), 16));
  const top = 280 + index * 96;
  const left = 300 + (index % 2) * 60;
  const width = 380 - (index % 3) * 70;
  for (let y = top; y < top + 46; y++) {
    for (let x = left; x < left + width; x++) {
      if (!insideRounded(x, y, left, top, width, 46, 16)) continue;
      const i = (y * SIZE + x) * 4;
      px[i] = r;
      px[i + 1] = g;
      px[i + 2] = b;
      px[i + 3] = 255;
    }
  }
});

const raw = Buffer.alloc((SIZE * 4 + 1) * SIZE);
for (let y = 0; y < SIZE; y++) {
  raw[y * (SIZE * 4 + 1)] = 0;
  Buffer.from(px.buffer, y * SIZE * 4, SIZE * 4).copy(raw, y * (SIZE * 4 + 1) + 1);
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0);
ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8;
ihdr[9] = 6;
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk("IHDR", ihdr),
  chunk("IDAT", deflateSync(raw, { level: 9 })),
  chunk("IEND", Buffer.alloc(0)),
]);
mkdirSync("build", { recursive: true });
writeFileSync("build/icon.png", png);
console.log("wrote build/icon.png", png.length, "bytes");
