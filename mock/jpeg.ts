/**
 * 최소 baseline JPEG 인코더 (순수 JS).
 *
 * 목 카메라가 외부 의존성 없이 진짜 JPEG 를 만들어야 하기 때문에 직접 구현한다.
 * FFmpeg 로 인코딩하면 편하지만, 그러면 "RTSP 브릿지가 안 되는 이유"를 찾는 도중
 * 목 카메라까지 같이 죽는다. 개발용 기준 장비는 독립적이어야 한다.
 *
 * 구성: 4:4:4 (서브샘플링 없음), 표준 양자화/허프만 테이블, AAN 고속 DCT.
 */

const ZIGZAG = [
  0, 1, 5, 6, 14, 15, 27, 28, 2, 4, 7, 13, 16, 26, 29, 42, 3, 8, 12, 17, 25, 30, 41, 43, 9, 11,
  18, 24, 31, 40, 44, 53, 10, 19, 23, 32, 39, 45, 52, 54, 20, 22, 33, 38, 46, 51, 55, 60, 21, 34,
  37, 47, 50, 56, 59, 61, 35, 36, 48, 49, 57, 58, 62, 63,
];

const YQT = [
  16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56,
  14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113,
  92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99,
];

const UVQT = [
  17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99,
  47, 66, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
];

const AASF = [
  1.0, 1.387039845, 1.306562965, 1.175875602, 1.0, 0.785694958, 0.5411961, 0.275899379,
];

// 표준 허프만 테이블 (ITU-T T.81 Annex K)
const STD_DC_LUM_CODES = [0, 0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
const STD_DC_LUM_VALUES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const STD_AC_LUM_CODES = [0, 0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d];
const STD_AC_LUM_VALUES = [
  0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07,
  0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0,
  0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28,
  0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49,
  0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69,
  0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89,
  0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7,
  0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5,
  0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2,
  0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
  0xf9, 0xfa,
];
const STD_DC_CHROM_CODES = [0, 0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0];
const STD_DC_CHROM_VALUES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const STD_AC_CHROM_CODES = [0, 0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77];
const STD_AC_CHROM_VALUES = [
  0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71,
  0x13, 0x22, 0x32, 0x81, 0x08, 0x14, 0x42, 0x91, 0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33, 0x52, 0xf0,
  0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16, 0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17, 0x18, 0x19, 0x1a, 0x26,
  0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48,
  0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68,
  0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87,
  0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5,
  0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3,
  0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda,
  0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
  0xf9, 0xfa,
];

type HuffTable = (readonly [number, number] | undefined)[];

function buildHuffTable(codeCounts: number[], values: number[]): HuffTable {
  const table: HuffTable = [];
  let code = 0;
  let k = 0;
  for (let length = 1; length <= 16; length++) {
    for (let i = 0; i < codeCounts[length]; i++) {
      table[values[k]] = [code, length] as const;
      code++;
      k++;
    }
    code <<= 1;
  }
  return table;
}

const YDC_HT = buildHuffTable(STD_DC_LUM_CODES, STD_DC_LUM_VALUES);
const YAC_HT = buildHuffTable(STD_AC_LUM_CODES, STD_AC_LUM_VALUES);
const UVDC_HT = buildHuffTable(STD_DC_CHROM_CODES, STD_DC_CHROM_VALUES);
const UVAC_HT = buildHuffTable(STD_AC_CHROM_CODES, STD_AC_CHROM_VALUES);

/** 값 → (비트수, 비트패턴). JPEG 카테고리 인코딩. */
const CATEGORY: number[] = [];
const BITCODE: [number, number][] = [];
{
  let nrLower = 1;
  let nrUpper = 2;
  for (let cat = 1; cat <= 15; cat++) {
    for (let nr = nrLower; nr < nrUpper; nr++) {
      CATEGORY[32767 + nr] = cat;
      BITCODE[32767 + nr] = [nr, cat];
      // 음수는 (값 + 2^cat - 1) 로 부호화한다. 값이 -nr 이므로 nrUpper-1-nr.
      CATEGORY[32767 - nr] = cat;
      BITCODE[32767 - nr] = [nrUpper - 1 - nr, cat];
    }
    nrLower <<= 1;
    nrUpper <<= 1;
  }
  CATEGORY[32767] = 0;
  BITCODE[32767] = [0, 0];
}

class BitWriter {
  private bytes: number[] = [];
  private acc = 0;
  private accBits = 0;

  byte(v: number): void {
    this.bytes.push(v & 0xff);
  }

  word(v: number): void {
    this.byte(v >> 8);
    this.byte(v);
  }

  /** 비트 단위 기록. 0xFF 가 나오면 0x00 을 채워 마커와 구분한다. */
  bits(value: number, length: number): void {
    for (let i = length - 1; i >= 0; i--) {
      this.acc = (this.acc << 1) | ((value >> i) & 1);
      this.accBits++;
      if (this.accBits === 8) {
        const b = this.acc & 0xff;
        this.bytes.push(b);
        if (b === 0xff) this.bytes.push(0x00);
        this.acc = 0;
        this.accBits = 0;
      }
    }
  }

  flushBits(): void {
    while (this.accBits > 0) this.bits(1, 1);
  }

  toBuffer(): Buffer {
    return Buffer.from(this.bytes);
  }
}

/** AAN 고속 DCT + 양자화. data 는 8x8 자연 순서, 결과도 자연 순서. */
function fdctQuant(data: Float64Array, fdtbl: Float64Array, out: Int32Array): void {
  let off = 0;
  for (let i = 0; i < 8; i++) {
    const d0 = data[off], d1 = data[off + 1], d2 = data[off + 2], d3 = data[off + 3];
    const d4 = data[off + 4], d5 = data[off + 5], d6 = data[off + 6], d7 = data[off + 7];

    const t0 = d0 + d7, t7 = d0 - d7;
    const t1 = d1 + d6, t6 = d1 - d6;
    const t2 = d2 + d5, t5 = d2 - d5;
    const t3 = d3 + d4, t4 = d3 - d4;

    let t10 = t0 + t3, t13 = t0 - t3;
    let t11 = t1 + t2;
    const t12 = t1 - t2;

    data[off] = t10 + t11;
    data[off + 4] = t10 - t11;
    const z1 = (t12 + t13) * 0.707106781;
    data[off + 2] = t13 + z1;
    data[off + 6] = t13 - z1;

    t10 = t4 + t5;
    t11 = t5 + t6;
    const t12b = t6 + t7;
    const z5 = (t10 - t12b) * 0.382683433;
    const z2 = 0.5411961 * t10 + z5;
    const z4 = 1.306562965 * t12b + z5;
    const z3 = t11 * 0.707106781;
    const z11 = t7 + z3, z13 = t7 - z3;

    data[off + 5] = z13 + z2;
    data[off + 3] = z13 - z2;
    data[off + 1] = z11 + z4;
    data[off + 7] = z11 - z4;
    off += 8;
  }

  for (let i = 0; i < 8; i++) {
    const d0 = data[i], d1 = data[i + 8], d2 = data[i + 16], d3 = data[i + 24];
    const d4 = data[i + 32], d5 = data[i + 40], d6 = data[i + 48], d7 = data[i + 56];

    const t0 = d0 + d7, t7 = d0 - d7;
    const t1 = d1 + d6, t6 = d1 - d6;
    const t2 = d2 + d5, t5 = d2 - d5;
    const t3 = d3 + d4, t4 = d3 - d4;

    let t10 = t0 + t3, t13 = t0 - t3;
    let t11 = t1 + t2;
    const t12 = t1 - t2;

    data[i] = t10 + t11;
    data[i + 32] = t10 - t11;
    const z1 = (t12 + t13) * 0.707106781;
    data[i + 16] = t13 + z1;
    data[i + 48] = t13 - z1;

    t10 = t4 + t5;
    t11 = t5 + t6;
    const t12b = t6 + t7;
    const z5 = (t10 - t12b) * 0.382683433;
    const z2 = 0.5411961 * t10 + z5;
    const z4 = 1.306562965 * t12b + z5;
    const z3 = t11 * 0.707106781;
    const z11 = t7 + z3, z13 = t7 - z3;

    data[i + 40] = z13 + z2;
    data[i + 24] = z13 - z2;
    data[i + 8] = z11 + z4;
    data[i + 56] = z11 - z4;
  }

  for (let i = 0; i < 64; i++) {
    const v = data[i] * fdtbl[i];
    out[i] = v > 0 ? (v + 0.5) | 0 : (v - 0.5) | 0;
  }
}

interface Tables {
  yTable: Int32Array;
  uvTable: Int32Array;
  fdtblY: Float64Array;
  fdtblUV: Float64Array;
}

function initTables(quality: number): Tables {
  const q = Math.min(100, Math.max(1, quality));
  const sf = q < 50 ? Math.floor(5000 / q) : Math.floor(200 - q * 2);

  const yTable = new Int32Array(64);
  const uvTable = new Int32Array(64);
  for (let i = 0; i < 64; i++) {
    yTable[ZIGZAG[i]] = Math.min(255, Math.max(1, Math.floor((YQT[i] * sf + 50) / 100)));
    uvTable[ZIGZAG[i]] = Math.min(255, Math.max(1, Math.floor((UVQT[i] * sf + 50) / 100)));
  }

  const fdtblY = new Float64Array(64);
  const fdtblUV = new Float64Array(64);
  let k = 0;
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      fdtblY[k] = 1 / (yTable[ZIGZAG[k]] * AASF[row] * AASF[col] * 8);
      fdtblUV[k] = 1 / (uvTable[ZIGZAG[k]] * AASF[row] * AASF[col] * 8);
      k++;
    }
  }
  return { yTable, uvTable, fdtblY, fdtblUV };
}

const scratch = new Float64Array(64);
const quantized = new Int32Array(64);
const zigzagged = new Int32Array(64);

function encodeBlock(
  w: BitWriter,
  block: Float64Array,
  fdtbl: Float64Array,
  dc: number,
  dcHt: HuffTable,
  acHt: HuffTable,
): number {
  scratch.set(block);
  fdctQuant(scratch, fdtbl, quantized);
  for (let i = 0; i < 64; i++) zigzagged[ZIGZAG[i]] = quantized[i];

  // DC: 직전 블록과의 차분
  const diff = zigzagged[0] - dc;
  if (diff === 0) {
    const c = dcHt[0]!;
    w.bits(c[0], c[1]);
  } else {
    const idx = 32767 + diff;
    const c = dcHt[CATEGORY[idx]]!;
    w.bits(c[0], c[1]);
    const b = BITCODE[idx];
    w.bits(b[0], b[1]);
  }

  // AC: 0 런 + 값
  let end = 63;
  while (end > 0 && zigzagged[end] === 0) end--;
  if (end === 0) {
    const c = acHt[0x00]!;
    w.bits(c[0], c[1]);
    return zigzagged[0];
  }

  let i = 1;
  while (i <= end) {
    const start = i;
    while (zigzagged[i] === 0 && i <= end) i++;
    let run = i - start;
    if (run >= 16) {
      const zrl = acHt[0xf0]!;
      for (let m = 16; m <= run; m += 16) w.bits(zrl[0], zrl[1]);
      run &= 15;
    }
    const idx = 32767 + zigzagged[i];
    const c = acHt[(run << 4) + CATEGORY[idx]]!;
    w.bits(c[0], c[1]);
    const b = BITCODE[idx];
    w.bits(b[0], b[1]);
    i++;
  }
  if (end !== 63) {
    const eob = acHt[0x00]!;
    w.bits(eob[0], eob[1]);
  }
  return zigzagged[0];
}

function writeHuffmanTable(
  w: BitWriter,
  id: number,
  codes: number[],
  values: number[],
): void {
  w.word(0xffc4);
  w.word(values.length + 19);
  w.byte(id);
  for (let i = 1; i <= 16; i++) w.byte(codes[i]);
  for (const v of values) w.byte(v);
}

/**
 * RGB 픽셀 버퍼(3바이트/픽셀)를 baseline JPEG 로 인코딩한다.
 * width/height 는 8의 배수가 아니어도 되며, 가장자리는 마지막 픽셀로 채운다.
 */
export function encodeJpeg(rgb: Uint8Array, width: number, height: number, quality = 70): Buffer {
  const { yTable, uvTable, fdtblY, fdtblUV } = initTables(quality);
  const w = new BitWriter();

  w.word(0xffd8); // SOI

  // APP0 / JFIF
  w.word(0xffe0);
  w.word(16);
  for (const ch of "JFIF") w.byte(ch.charCodeAt(0));
  w.byte(0);
  w.byte(1); w.byte(1); // 버전 1.1
  w.byte(0);            // 밀도 단위 없음
  w.word(1); w.word(1); // X/Y 밀도
  w.byte(0); w.byte(0); // 썸네일 없음

  // DQT
  w.word(0xffdb);
  w.word(132);
  w.byte(0);
  for (let i = 0; i < 64; i++) w.byte(yTable[i]);
  w.byte(1);
  for (let i = 0; i < 64; i++) w.byte(uvTable[i]);

  // SOF0 — 3 컴포넌트, 전부 1x1 샘플링(4:4:4)
  w.word(0xffc0);
  w.word(17);
  w.byte(8);
  w.word(height);
  w.word(width);
  w.byte(3);
  w.byte(1); w.byte(0x11); w.byte(0);
  w.byte(2); w.byte(0x11); w.byte(1);
  w.byte(3); w.byte(0x11); w.byte(1);

  writeHuffmanTable(w, 0x00, STD_DC_LUM_CODES, STD_DC_LUM_VALUES);
  writeHuffmanTable(w, 0x10, STD_AC_LUM_CODES, STD_AC_LUM_VALUES);
  writeHuffmanTable(w, 0x01, STD_DC_CHROM_CODES, STD_DC_CHROM_VALUES);
  writeHuffmanTable(w, 0x11, STD_AC_CHROM_CODES, STD_AC_CHROM_VALUES);

  // SOS
  w.word(0xffda);
  w.word(12);
  w.byte(3);
  w.byte(1); w.byte(0x00);
  w.byte(2); w.byte(0x11);
  w.byte(3); w.byte(0x11);
  w.byte(0); w.byte(63); w.byte(0);

  const yBlock = new Float64Array(64);
  const uBlock = new Float64Array(64);
  const vBlock = new Float64Array(64);
  let dcY = 0, dcU = 0, dcV = 0;

  for (let by = 0; by < height; by += 8) {
    for (let bx = 0; bx < width; bx += 8) {
      for (let r = 0; r < 8; r++) {
        const sy = Math.min(by + r, height - 1);
        for (let c = 0; c < 8; c++) {
          const sx = Math.min(bx + c, width - 1);
          const p = (sy * width + sx) * 3;
          const R = rgb[p], G = rgb[p + 1], B = rgb[p + 2];
          const k = r * 8 + c;
          // BT.601 RGB → YCbCr, 레벨 시프트(-128) 포함
          yBlock[k] = 0.299 * R + 0.587 * G + 0.114 * B - 128;
          uBlock[k] = -0.16874 * R - 0.33126 * G + 0.5 * B;
          vBlock[k] = 0.5 * R - 0.41869 * G - 0.08131 * B;
        }
      }
      dcY = encodeBlock(w, yBlock, fdtblY, dcY, YDC_HT, YAC_HT);
      dcU = encodeBlock(w, uBlock, fdtblUV, dcU, UVDC_HT, UVAC_HT);
      dcV = encodeBlock(w, vBlock, fdtblUV, dcV, UVDC_HT, UVAC_HT);
    }
  }

  w.flushBits();
  w.word(0xffd9); // EOI
  return w.toBuffer();
}
