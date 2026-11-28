import type { EncoderLike } from '../strencode.js';

export const crc32: (buf: Uint8Array) => number;
export const crc32String: (value: string, encoding?: EncoderLike) => number;
export const crc32Combine: (crcA: number, crcB: number, lengthB: number) => number;
