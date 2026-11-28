import { FormatMismatch, UnexpectedEOFError } from '../../error.js';

export const decompressLZ10 = (src: Uint8Array, size: number): Uint8Array => {
  const out = new Uint8Array(size);
  let ip = 0;
  let op = 0;

  while (op < size) {
    if (ip >= src.length) throw new UnexpectedEOFError('LZ10 stream ended before the output was complete');
    const flags = src[ip++];

    for (let bit = 7; bit >= 0 && op < size; bit--) {
      if (flags & (1 << bit)) {
        if (ip + 1 >= src.length) throw new UnexpectedEOFError('LZ10 match token is truncated');
        const first = src[ip++];
        const second = src[ip++];
        const length = (first >> 4) + 3;
        const distance = (((first & 0xF) << 8) | second) + 1;
        if (distance > op) throw new FormatMismatch(`LZ10 match distance ${distance} exceeds output position ${op}`);

        for (let i = 0; i < length && op < size; i++) {
          out[op] = out[op - distance];
          op++;
        }
      } else {
        if (ip >= src.length) throw new UnexpectedEOFError('LZ10 literal is truncated');
        out[op++] = src[ip++];
      }
    }
  }

  return out;
};

const HASH_SIZE = 1 << 16;
const MAX_DISTANCE = 0x1000;
const MAX_LENGTH = 18;
const MIN_LENGTH = 3;

const hash3 = (src: Uint8Array, index: number): number => (Math.imul((src[index] << 16) | (src[index + 1] << 8) | src[index + 2], 0x9E3779B9) >>> 16); // very shrimple w/ good ol not-so-golden ratio
export const compressLZ10 = (src: Uint8Array): Uint8Array => {
  if (src.length === 0) return new Uint8Array(0);

  const out: number[] = [];
  const head = new Int32Array(HASH_SIZE).fill(-1);
  const previous = new Int32Array(src.length).fill(-1);

  const insert = (index: number): void => {
    if (index + 2 >= src.length) return;
    const hash = hash3(src, index);
    previous[index] = head[hash];
    head[hash] = index;
  };

  let ip = 0;
  while (ip < src.length) {
    const flagIndex = out.length;
    out.push(0);
    let flags = 0;

    for (let bit = 7; bit >= 0 && ip < src.length; bit--) {
      let bestLength = 0;
      let bestDistance = 0;

      if (ip + 2 < src.length) {
        const maxLength = Math.min(MAX_LENGTH, src.length - ip);
        for (let candidate = head[hash3(src, ip)]; candidate >= 0 && ip - candidate <= MAX_DISTANCE; candidate = previous[candidate]) {
          if (candidate === ip - 1) continue;
          if (bestLength > 0 && src[candidate + bestLength - 1] !== src[ip + bestLength - 1]) continue;

          let length = 0;
          while (length < maxLength && src[candidate + length] === src[ip + length]) length++;
          if (length >= MIN_LENGTH && length >= bestLength) {
            bestLength = length;
            bestDistance = ip - candidate;
          }
        }
      }

      if (bestLength >= MIN_LENGTH) {
        flags |= 1 << bit;
        const distance = bestDistance - 1;
        out.push(((bestLength - MIN_LENGTH) << 4) | (distance >> 8), distance & 0xFF);
        for (let i = 0; i < bestLength; i++) insert(ip + i);
        ip += bestLength;
      } else {
        out.push(src[ip]);
        insert(ip);
        ip++;
      }
    }

    out[flagIndex] = flags;
  }

  return Uint8Array.from(out);
};
