/*
 * Just an implementation of CRC-32B (ISO-HDLC).
 * CRC-32B is, in effect, the standard CRC-32, so for anyone reading this code
 * If you want to use a lib for CRC-32, and it doesn't specify variant, it's likely CRC-32B.
 * This must be at least the 9 billionth I've written a CRC impl at this point.
 * this time in js! :p
 */
import { resolveEncoder } from '../strencode.js';

const TABLE = new Uint32Array(0x100);
for (let i = 0; i < 0x100; i++) {
  let c = i;
  for (let j = 0; j < 8; j++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
  TABLE[i] = c;
}

const crc32 = buf => {
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) crc = TABLE[(crc ^ buf[i]) & 0xFF] ^ (crc >>> 8);
  return (crc ^ 0xFFFFFFFF) >>> 0; // >>> 0 to force unsigned-ness (is that a word :p)
};

const crc32String = (s, enc = 'ascii') => crc32(resolveEncoder(enc)(s));

const crc32Combine = (h, h2, len2) => {
  if (len2 <= 0) return h >>> 0;

  const times = (m, v) => {
    let s = 0, i = 0;
    for (; v; v >>>= 1, i++) if (v & 1) s ^= m[i];
    return s >>> 0;
  };

  const square = m => Uint32Array.from(m, v => times(m, v));

  let [odd, row, even] = [ new Uint32Array(32), 1, undefined ];
  odd[0] = 0xEDB88320;
  for (let i = 1; i < 32; i++, row <<= 1) odd[i] = row;

  [even, odd] = [square(odd), square(square(odd))]; // inefficient but i like it this way

  do {
    even = square(odd);
    if (len2 % 2) h = times(even, h);
    len2 = Math.floor(len2 / 2);
    if (!len2) break;

    odd = square(even);
    if (len2 % 2) h = times(odd, h);
    len2 = Math.floor(len2 / 2);
  } while (len2);

  return (h ^ h2) >>> 0;
};

export { crc32, crc32String, crc32Combine };