const IV: readonly number[] = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
const MSG_PERM: readonly number[] = [2, 6, 3, 10, 7, 0, 4, 13, 1, 11, 12, 5, 9, 14, 15, 8];
const CHUNK_START = 1;
const CHUNK_END = 2;
const PARENT = 4;
const ROOT = 8;
const BLOCK_LEN = 64;
const CHUNK_LEN = 1024;

interface CompressedChunk {
  readonly cv: Uint32Array;
  readonly lastWords: Uint32Array;
  readonly lastLen: number;
  readonly lastFlags: number;
}

function ivWords(): Uint32Array {
  return new Uint32Array(IV);
}

function u32At(arr: Uint32Array, idx: number): number {
  return arr[idx] ?? 0;
}

function rotr32(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

function gStep(v: Uint32Array, a: number, b: number, c: number, d: number, mx: number, my: number): void {
  v[a] = u32At(v, a) + u32At(v, b) + mx;
  v[d] = rotr32(u32At(v, d) ^ u32At(v, a), 16);
  v[c] = u32At(v, c) + u32At(v, d);
  v[b] = rotr32(u32At(v, b) ^ u32At(v, c), 12);
  v[a] = u32At(v, a) + u32At(v, b) + my;
  v[d] = rotr32(u32At(v, d) ^ u32At(v, a), 8);
  v[c] = u32At(v, c) + u32At(v, d);
  v[b] = rotr32(u32At(v, b) ^ u32At(v, c), 7);
}

function roundStep(v: Uint32Array, m: Uint32Array): void {
  gStep(v, 0, 4, 8, 12, u32At(m, 0), u32At(m, 1));
  gStep(v, 1, 5, 9, 13, u32At(m, 2), u32At(m, 3));
  gStep(v, 2, 6, 10, 14, u32At(m, 4), u32At(m, 5));
  gStep(v, 3, 7, 11, 15, u32At(m, 6), u32At(m, 7));
  gStep(v, 0, 5, 10, 15, u32At(m, 8), u32At(m, 9));
  gStep(v, 1, 6, 11, 12, u32At(m, 10), u32At(m, 11));
  gStep(v, 2, 7, 8, 13, u32At(m, 12), u32At(m, 13));
  gStep(v, 3, 4, 9, 14, u32At(m, 14), u32At(m, 15));
}

function permuteMsg(m: Uint32Array): Uint32Array {
  const next = new Uint32Array(16);
  for (let i = 0; i < 16; i++) next[i] = u32At(m, MSG_PERM[i] ?? 0);
  return next;
}

function compress(cv: Uint32Array, words: Uint32Array, blockLen: number, counter: number, flags: number): Uint32Array {
  const v = new Uint32Array(16);
  for (let i = 0; i < 8; i++) v[i] = u32At(cv, i);
  for (let i = 0; i < 4; i++) v[8 + i] = IV[i] ?? 0;
  v[12] = counter >>> 0;
  v[13] = Math.floor(counter / 0x100000000) >>> 0;
  v[14] = blockLen;
  v[15] = flags;
  let msg = words;
  for (let r = 0; r < 7; r++) {
    roundStep(v, msg);
    if (r < 6) msg = permuteMsg(msg);
  }
  for (let i = 0; i < 8; i++) {
    v[i] = u32At(v, i) ^ u32At(v, i + 8);
    v[i + 8] = u32At(v, i + 8) ^ u32At(cv, i);
  }
  return v;
}

function wordsFromSlice(bytes: Uint8Array, start: number, len: number): Uint32Array {
  const padded = new Uint8Array(BLOCK_LEN);
  padded.set(bytes.subarray(start, start + len));
  const dv = new DataView(padded.buffer);
  const words = new Uint32Array(16);
  for (let i = 0; i < 16; i++) words[i] = dv.getUint32(i * 4, true);
  return words;
}

function concatWords(left: Uint32Array, right: Uint32Array): Uint32Array {
  const out = new Uint32Array(16);
  out.set(left.subarray(0, 8), 0);
  out.set(right.subarray(0, 8), 8);
  return out;
}

function compressChunk(chunk: Uint8Array, chunkCounter: number): CompressedChunk {
  let cv = ivWords();
  const totalBlocks = chunk.length === 0 ? 1 : Math.ceil(chunk.length / BLOCK_LEN);
  let lastWords: Uint32Array = new Uint32Array(16);
  let lastLen = 0;
  let lastFlags = 0;
  for (let b = 0; b < totalBlocks; b++) {
    const start = b * BLOCK_LEN;
    const len = Math.min(BLOCK_LEN, chunk.length - start);
    const words = wordsFromSlice(chunk, start, len);
    let flags = 0;
    if (b === 0) flags |= CHUNK_START;
    if (b === totalBlocks - 1) flags |= CHUNK_END;
    if (b < totalBlocks - 1) {
      cv = compress(cv, words, len, chunkCounter, flags).subarray(0, 8);
    } else {
      lastWords = words;
      lastLen = len;
      lastFlags = flags;
    }
  }
  return { cv, lastWords, lastLen, lastFlags };
}

function mergeCvStack(stack: Uint32Array[], totalChunks: number, newCv: Uint32Array): void {
  let cv = newCv;
  let n = totalChunks;
  while ((n & 1) === 0) {
    const left = stack.pop();
    if (left === undefined) break;
    cv = compress(ivWords(), concatWords(left, cv), BLOCK_LEN, 0, PARENT).subarray(0, 8);
    n >>>= 1;
  }
  stack.push(cv);
}

function extractRootBytes(cv: Uint32Array, words: Uint32Array, blockLen: number, flags: number, outLen: number): Uint8Array {
  const out = new Uint8Array(outLen);
  const blocks = Math.ceil(outLen / BLOCK_LEN);
  for (let counter = 0; counter < blocks; counter++) {
    const state = compress(cv, words, blockLen, counter, flags | ROOT);
    const blockBytes = new Uint8Array(BLOCK_LEN);
    const dv = new DataView(blockBytes.buffer);
    for (let i = 0; i < 16; i++) dv.setUint32(i * 4, u32At(state, i), true);
    const offset = counter * BLOCK_LEN;
    out.set(blockBytes.subarray(0, Math.min(BLOCK_LEN, outLen - offset)), offset);
  }
  return out;
}

export function blake3DigestCore(input: Uint8Array, outLen = 16): Uint8Array {
  if (outLen <= 0) return new Uint8Array(0);
  if (input.length <= CHUNK_LEN) {
    const chunk = compressChunk(input, 0);
    return extractRootBytes(chunk.cv, chunk.lastWords, chunk.lastLen, chunk.lastFlags, outLen);
  }
  const numChunks = Math.ceil(input.length / CHUNK_LEN);
  const stack: Uint32Array[] = [];
  for (let c = 0; c < numChunks - 1; c++) {
    const start = c * CHUNK_LEN;
    const chunk = compressChunk(input.subarray(start, start + CHUNK_LEN), c);
    const cv = compress(chunk.cv, chunk.lastWords, chunk.lastLen, c, chunk.lastFlags).subarray(0, 8);
    mergeCvStack(stack, c + 1, cv);
  }
  const lastIdx = numChunks - 1;
  const lastRes = compressChunk(input.subarray(lastIdx * CHUNK_LEN), lastIdx);
  let rightCv = compress(lastRes.cv, lastRes.lastWords, lastRes.lastLen, lastIdx, lastRes.lastFlags).subarray(0, 8);
  while (stack.length > 1) {
    const left = stack.pop();
    if (left === undefined) break;
    rightCv = compress(ivWords(), concatWords(left, rightCv), BLOCK_LEN, 0, PARENT).subarray(0, 8);
  }
  const rootLeft = stack.pop() ?? ivWords();
  return extractRootBytes(ivWords(), concatWords(rootLeft, rightCv), BLOCK_LEN, PARENT, outLen);
}
