// Pure ISO/IEC 18004 QR Code matrix generator (Versions 1–6, ECC Level L, Byte Mode).
// Supports UTF-8 strings up to 134 bytes (covers all check-in URLs and join codes).

const VERSION_SPECS_L = [
  null,
  { total: 26, data: 19, ecPerBlock: 7, blocks: 1, align: [] },
  { total: 44, data: 34, ecPerBlock: 10, blocks: 1, align: [6, 18] },
  { total: 70, data: 55, ecPerBlock: 15, blocks: 1, align: [6, 22] },
  { total: 100, data: 80, ecPerBlock: 20, blocks: 1, align: [6, 26] },
  { total: 134, data: 108, ecPerBlock: 26, blocks: 1, align: [6, 30] },
  { total: 172, data: 136, ecPerBlock: 18, blocks: 2, align: [6, 34] },
];

// GF(256) log/exp tables with primitive polynomial 0x11D
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

const gfMul = (a, b) => (a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]]);

const buildRsGenerator = (degree) => {
  let poly = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array(poly.length + 1).fill(0);
    const root = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  return poly;
};

const computeRsRemainder = (dataBytes, ecCount) => {
  const gen = buildRsGenerator(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < dataBytes.length; i += 1) {
    const factor = dataBytes[i] ^ rem[0];
    for (let j = 0; j < ecCount - 1; j += 1) {
      rem[j] = rem[j + 1];
    }
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j += 1) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return rem;
};

const computeFormatBits = (ecLevelBits, mask) => {
  const data = (ecLevelBits << 3) | mask;
  let rem = data << 10;
  for (let bit = 14; bit >= 10; bit -= 1) {
    if ((rem >> bit) & 1) {
      rem ^= 0x537 << (bit - 10);
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
};

const applyMaskCondition = (mask, r, c) => {
  switch (mask) {
    case 0:
      return (r + c) % 2 === 0;
    case 1:
      return r % 2 === 0;
    case 2:
      return c % 3 === 0;
    case 3:
      return (r + c) % 3 === 0;
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default:
      return false;
  }
};

const scorePenalty = (modules, size) => {
  let penalty = 0;

  // Rule 1: runs of 5+ identical modules in rows & cols
  for (let i = 0; i < size; i += 1) {
    let rowRun = 1;
    let colRun = 1;
    for (let j = 1; j < size; j += 1) {
      if (modules[i][j] === modules[i][j - 1]) {
        rowRun += 1;
        if (rowRun === 5) penalty += 3;
        else if (rowRun > 5) penalty += 1;
      } else {
        rowRun = 1;
      }
      if (modules[j][i] === modules[j - 1][i]) {
        colRun += 1;
        if (colRun === 5) penalty += 3;
        else if (colRun > 5) penalty += 1;
      } else {
        colRun = 1;
      }
    }
  }

  // Rule 2: 2x2 blocks
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const v = modules[r][c];
      if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) {
        penalty += 3;
      }
    }
  }

  return penalty;
};

export function generateQrMatrix(text) {
  const payload = new TextEncoder().encode(String(text ?? ''));
  let version = 1;
  while (
    version < VERSION_SPECS_L.length &&
    payload.length + 2 > VERSION_SPECS_L[version].data
  ) {
    version += 1;
  }
  if (version >= VERSION_SPECS_L.length) {
    throw new Error('QR payload exceeds maximum supported length (134 bytes).');
  }

  const spec = VERSION_SPECS_L[version];
  const size = 17 + version * 4;

  // 1. Encode Byte-mode data stream
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i -= 1) {
      bits.push((val >> i) & 1);
    }
  };

  pushBits(0b0100, 4); // Byte mode
  pushBits(payload.length, 8); // 8-bit length for V1–V9
  for (const byte of payload) pushBits(byte, 8);

  const maxDataBits = spec.data * 8;
  const termLen = Math.min(4, maxDataBits - bits.length);
  pushBits(0, termLen);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataBytes = new Uint8Array(spec.data);
  for (let i = 0; i < bits.length / 8; i += 1) {
    let b = 0;
    for (let k = 0; k < 8; k += 1) b = (b << 1) | bits[i * 8 + k];
    dataBytes[i] = b;
  }
  const pads = [0xec, 0x11];
  for (let i = bits.length / 8, p = 0; i < spec.data; i += 1, p ^= 1) {
    dataBytes[i] = pads[p];
  }

  // 2. Reed-Solomon blocks & interleaving
  const blockDataSize = spec.data / spec.blocks;
  const dataBlocks = [];
  const ecBlocks = [];
  for (let b = 0; b < spec.blocks; b += 1) {
    const slice = dataBytes.subarray(b * blockDataSize, (b + 1) * blockDataSize);
    dataBlocks.push(slice);
    ecBlocks.push(computeRsRemainder(slice, spec.ecPerBlock));
  }

  const allCodewords = [];
  for (let i = 0; i < blockDataSize; i += 1) {
    for (let b = 0; b < spec.blocks; b += 1) allCodewords.push(dataBlocks[b][i]);
  }
  for (let i = 0; i < spec.ecPerBlock; i += 1) {
    for (let b = 0; b < spec.blocks; b += 1) allCodewords.push(ecBlocks[b][i]);
  }

  // 3. Build base matrix & function reservation grid
  const base = Array.from({ length: size }, () => new Array(size).fill(false));
  const isFunc = Array.from({ length: size }, () => new Array(size).fill(false));

  const setFunc = (r, c, dark) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    base[r][c] = Boolean(dark);
    isFunc[r][c] = true;
  };

  const placeFinder = (topR, topC) => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFunc(topR + dr, topC + dc, inOuter && (onBorder || inCore));
      }
    }
  };

  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i += 1) {
    if (!isFunc[6][i]) setFunc(6, i, i % 2 === 0);
    if (!isFunc[i][6]) setFunc(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  for (const ar of spec.align) {
    for (const ac of spec.align) {
      if (isFunc[ar][ac]) continue;
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFunc(ar + dr, ac + dc, dist !== 1);
        }
      }
    }
  }

  // Dark module & reserved format cells
  setFunc(size - 8, 8, true);
  for (let i = 0; i <= 8; i += 1) {
    if (!isFunc[8][i]) setFunc(8, i, false);
    if (!isFunc[i][8]) setFunc(i, 8, false);
  }
  for (let i = 0; i < 8; i += 1) {
    setFunc(8, size - 1 - i, false);
  }
  for (let i = 0; i < 7; i += 1) {
    setFunc(size - 1 - i, 8, false);
  }

  // 4. Zigzag data placement
  let bitIdx = 0;
  const totalBits = allCodewords.length * 8;
  let upward = true;
  for (let rightCol = size - 1; rightCol >= 1; rightCol -= 2) {
    if (rightCol === 6) rightCol = 5;
    for (let step = 0; step < size; step += 1) {
      const r = upward ? size - 1 - step : step;
      for (let dc = 0; dc < 2; dc += 1) {
        const c = rightCol - dc;
        if (!isFunc[r][c]) {
          let dark = false;
          if (bitIdx < totalBits) {
            const byte = allCodewords[bitIdx >> 3];
            dark = ((byte >> (7 - (bitIdx & 7))) & 1) === 1;
            bitIdx += 1;
          }
          base[r][c] = dark;
        }
      }
    }
    upward = !upward;
  }

  // 5. Evaluate masks 0..7 and stamp format info
  const writeFormatInfo = (grid, mask) => {
    const fmt = computeFormatBits(0b01, mask); // 0b01 = ECC Level L
    const bit = (i) => ((fmt >> i) & 1) === 1;

    // Top-left copy
    const tlCoords = [
      [0, 8], [1, 8], [2, 8], [3, 8], [4, 8], [5, 8], [7, 8], [8, 8],
      [8, 7], [8, 5], [8, 4], [8, 3], [8, 2], [8, 1], [8, 0],
    ];
    for (let i = 0; i < 15; i += 1) {
      const [r, c] = tlCoords[i];
      grid[r][c] = bit(i);
    }

    // Top-right (bits 0..7) & Bottom-left (bits 8..14)
    for (let i = 0; i < 8; i += 1) {
      grid[8][size - 1 - i] = bit(i);
    }
    for (let i = 8; i < 15; i += 1) {
      grid[size - 15 + i][8] = bit(i);
    }
  };

  let bestGrid = null;
  let bestScore = Infinity;

  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = base.map((row, r) =>
      row.map((cell, c) => (!isFunc[r][c] && applyMaskCondition(mask, r, c) ? !cell : cell))
    );
    writeFormatInfo(candidate, mask);
    const score = scorePenalty(candidate, size);
    if (score < bestScore) {
      bestScore = score;
      bestGrid = candidate;
    }
  }

  return bestGrid;
}
