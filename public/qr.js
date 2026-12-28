// Minimal QR encoder (byte mode, level M, versions 1-10): enough for an otpauth URL,
// generated locally so the TOTP secret never leaves the browser.
const BLOCKS = [
  [10, [16]], [16, [28]], [26, [44]], [18, [32, 32]], [24, [43, 43]],
  [16, [27, 27, 27, 27]], [18, [31, 31, 31, 31]], [22, [38, 38, 39, 39]],
  [22, [36, 36, 36, 37, 37]], [26, [43, 43, 43, 43, 44]],
];
const ALIGN = [[], [6,18], [6,22], [6,26], [6,30], [6,34], [6,22,38], [6,24,42], [6,26,46], [6,28,50]];

const EXP = [], LOG = [];
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = x;
  LOG[x] = i;
  x = x << 1 ^ (x & 128 ? 0x11d : 0);
}
const mul = (a, b) => a && b ? EXP[(LOG[a] + LOG[b]) % 255] : 0;

function errorCorrection(data, count) {
  let generator = [1];
  for (let i = 0; i < count; i++) {
    generator = [...generator, 0].map((value, j) => value ^ mul(generator[j - 1] || 0, EXP[i]));
  }
  const rest = [...data, ...Array(count).fill(0)];
  for (let i = 0; i < data.length; i++) {
    const factor = rest[i];
    for (let j = 0; j < generator.length; j++) rest[i + j] ^= mul(generator[j], factor);
  }
  return rest.slice(data.length);
}

function bch(value, poly, bits) {
  let rest = value << bits;
  for (let i = 31 - Math.clz32(rest); i >= bits; i = 31 - Math.clz32(rest)) rest ^= poly << (i - bits);
  return value << bits | rest;
}

export function qrMatrix(text) {
  const bytes = [...new TextEncoder().encode(text)];
  const version = BLOCKS.findIndex(([, blocks], i) =>
    bytes.length + (i < 9 ? 2 : 3) <= blocks.reduce((a, b) => a + b)) + 1;
  if (!version) throw new Error("Text too long for a QR code");
  const [ecCount, blocks] = BLOCKS[version - 1];
  const capacity = blocks.reduce((a, b) => a + b);

  let bits = "0100" + bytes.length.toString(2).padStart(version < 10 ? 8 : 16, "0")
    + bytes.map(b => b.toString(2).padStart(8, "0")).join("");
  bits += "0".repeat(Math.min(4, capacity * 8 - bits.length));
  bits += "0".repeat((8 - bits.length % 8) % 8);
  const data = bits.match(/.{8}/g).map(b => parseInt(b, 2));
  for (let pad = 236; data.length < capacity; pad ^= 236 ^ 17) data.push(pad);

  let offset = 0;
  const parts = blocks.map(size => data.slice(offset, offset += size));
  const checks = parts.map(part => errorCorrection(part, ecCount));
  const words = [];
  for (let i = 0; i < Math.max(...blocks); i++) for (const p of parts) if (i < p.length) words.push(p[i]);
  for (let i = 0; i < ecCount; i++) for (const c of checks) words.push(c[i]);

  const size = version * 4 + 17;
  const grid = Array.from({ length:size }, () => Array(size).fill(null));
  const set = (x, y, dark) => { grid[y][x] = dark ? 1 : 0; };
  for (const [left, top] of [[0, 0], [size - 7, 0], [0, size - 7]]) {
    for (let dy = -1; dy <= 7; dy++) for (let dx = -1; dx <= 7; dx++) {
      const x = left + dx, y = top + dy;
      const ring = Math.max(Math.abs(dx - 3), Math.abs(dy - 3));
      if (x >= 0 && y >= 0 && x < size && y < size) set(x, y, ring !== 2 && ring !== 4);
    }
  }
  for (const cx of ALIGN[version - 1]) for (const cy of ALIGN[version - 1]) {
    if (grid[cy][cx] !== null) continue;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
  }
  for (let i = 8; i < size - 8; i++) {
    set(i, 6, i % 2 === 0);
    set(6, i, i % 2 === 0);
  }
  const format = bch(0, 0x537, 10) ^ 0x5412; // level M, mask 0
  for (let i = 0; i < 15; i++) {
    const dark = format >> i & 1;
    set(8, i < 6 ? i : i < 8 ? i + 1 : size - 15 + i, dark);
    set(i < 8 ? size - 1 - i : i < 9 ? 15 - i : 14 - i, 8, dark);
  }
  set(8, size - 8, 1);
  if (version >= 7) {
    const info = bch(version, 0x1f25, 12);
    for (let i = 0; i < 18; i++) {
      const dark = info >> i & 1;
      set(size - 11 + i % 3, Math.floor(i / 3), dark);
      set(Math.floor(i / 3), size - 11 + i % 3, dark);
    }
  }

  let index = 0, up = true;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right--;
    for (let i = 0; i < size; i++) {
      const y = up ? size - 1 - i : i;
      for (const x of [right, right - 1]) {
        if (grid[y][x] !== null) continue;
        const bit = index < words.length * 8 ? words[index >> 3] >> (7 - index % 8) & 1 : 0;
        index++;
        set(x, y, bit ^ ((x + y) % 2 === 0));
      }
    }
    up = !up;
  }
  return grid;
}

export function qrSvg(text, label) {
  const grid = qrMatrix(text);
  const size = grid.length + 8;
  const path = grid.flatMap((row, y) => row.map((dark, x) => dark ? `M${x + 4} ${y + 4}h1v1h-1z` : "")).join("");
  return `<svg class="qr" viewBox="0 0 ${size} ${size}" role="img" aria-label="${label}" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
}
