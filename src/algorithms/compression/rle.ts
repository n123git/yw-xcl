import { UnexpectedEOFError } from '../../error.js';

export const decompressRLE = (src: Uint8Array, size: number): Uint8Array => {
  const out = new Uint8Array(size);
  let ip = 0;
  let op = 0;

  while (op < size) {
    if (ip >= src.length) throw new UnexpectedEOFError('RLE stream ended before the output was complete');
    const flag = src[ip++];

    if (flag & 0x80) {
      if (ip >= src.length) throw new UnexpectedEOFError('RLE run value is truncated');
      const length = (flag & 0x7F) + 3;
      const value = src[ip++];
      for (let i = 0; i < length && op < size; i++) out[op++] = value;
    } else {
      const length = flag + 1;
      if (ip + length > src.length) throw new UnexpectedEOFError('RLE literal is truncated');
      const count = Math.min(length, size - op);
      out.set(src.subarray(ip, ip + count), op);
      op += count;
      ip += length;
    }
  }

  return out;
};

export const compressRLE = (data: Uint8Array): Uint8Array => {
  const out: number[] = [];
  const literals: number[] = [];

  const flushLiterals = (): void => {
    for (let start = 0; start < literals.length; start += 128) {
      const chunk = literals.slice(start, start + 128);
      out.push(chunk.length - 1, ...chunk);
    }
    literals.length = 0;
  };

  let i = 0;
  while (i < data.length) {
    let run = 1;
    while (i + run < data.length && data[i + run] === data[i] && run < 130) run++;

    if (run >= 3) {
      flushLiterals();
      out.push(0x80 | (run - 3), data[i]);
    } else {
      for (let k = 0; k < run; k++) literals.push(data[i]);
      if (literals.length >= 128) flushLiterals();
    }
    i += run;
  }
  flushLiterals();

  return Uint8Array.from(out);
};
