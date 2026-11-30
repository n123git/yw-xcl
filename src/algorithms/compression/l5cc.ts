import { deflateSync, inflateSync } from 'node:zlib';
import { BinaryReader } from '../../binary.js';
import { FormatMismatch, UnsupportedDataError } from '../../error.js';
import { compressHuffman4, compressHuffman8, decompressHuffman4, decompressHuffman8, HuffmanLayoutError } from './huffman.ts';
import { compressLZ10, decompressLZ10 } from './lz10.ts';
import { compressRLE, decompressRLE } from './rle.ts';

/*
 * Implements Level5's compression format
 * Unofficially called L5CC (Level5 Compressed Container)
 * For a spec, see:
 * https://ykw-modding.github.io/yo-docs/modding-resources/file-formats/level5-compressed-container.html
 */
export enum CompressionMethod {
  None = 0,
  LZ10 = 1,
  Huffman4 = 2,
  Huffman8 = 3,
  RLE = 4,
  ZLib = 5, // most yw games dont support this!
}

export const compressionMethodNames: Record<CompressionMethod, string> = {
  [CompressionMethod.None]: 'none',
  [CompressionMethod.LZ10]: 'lz10',
  [CompressionMethod.Huffman4]: 'huffman4',
  [CompressionMethod.Huffman8]: 'huffman8',
  [CompressionMethod.RLE]: 'rle',
  [CompressionMethod.ZLib]: 'zlib',
};

export const L5CC_HEADER_SIZE = 4;
export interface L5CCHeader {
  method: CompressionMethod;
  size: number;
}

export interface L5CCFile {
  header: L5CCHeader;
  data: Uint8Array;
}

export const readL5CCHeader = (buf: Uint8Array): L5CCHeader => {
  const reader = new BinaryReader(buf);
  const raw = reader.u32();
  const method = raw & 0x7;

  if (method > CompressionMethod.ZLib) throw new UnsupportedDataError(`unknown L5CC compression method ${method}`);
  return { method, size: raw >>> 3 };
};

export const decompressL5CC = (buf: Uint8Array): L5CCFile => {
  const header = readL5CCHeader(buf);
  const src = buf.subarray(L5CC_HEADER_SIZE);
  let data: Uint8Array;

  switch (header.method) {
    case CompressionMethod.None:
      if (src.length !== header.size) throw new FormatMismatch(`uncompressed L5CC size mismatch: header says ${header.size}, payload is ${src.length}`);
      data = src;
      break;
    case CompressionMethod.LZ10:
      data = decompressLZ10(src, header.size);
      break;
    case CompressionMethod.Huffman4:
      data = decompressHuffman4(src, header.size);
      break;
    case CompressionMethod.Huffman8:
      data = decompressHuffman8(src, header.size);
      break;
    case CompressionMethod.RLE:
      data = decompressRLE(src, header.size);
      break;
    case CompressionMethod.ZLib: // TODO: warn on ZLib in validation and such
      try {
        data = inflateSync(src, { maxOutputLength: Math.max(header.size, 1) });
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ERR_BUFFER_TOO_LARGE')
          throw new FormatMismatch(`decompressed data exceeds the header size ${header.size}`);
        throw error;
      }
      break;
    default:
      throw new UnsupportedDataError(`unknown L5CC compression method ${header.method}`);
  }

  if (data.length !== header.size) throw new FormatMismatch(`decompressed size mismatch: header says ${header.size}, got ${data.length}`);
  return { header, data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) };
};

const encodePayload = (data: Uint8Array, method: CompressionMethod): Uint8Array => {
  switch (method) {
    case CompressionMethod.None:
      return data;
    case CompressionMethod.LZ10:
      return compressLZ10(data);
    case CompressionMethod.ZLib:
      return deflateSync(data);
    case CompressionMethod.Huffman4:
      return compressHuffman4(data);
    case CompressionMethod.RLE:
      return compressRLE(data);
    case CompressionMethod.Huffman8:
      return compressHuffman8(data);
    default:
      throw new UnsupportedDataError(`unknown L5CC compression method ${method}`);
  }
};

// ascending method ID since ties keep the lower ID
const AUTO_CANDIDATES = [CompressionMethod.LZ10, CompressionMethod.Huffman4, CompressionMethod.Huffman8, CompressionMethod.RLE] as const;

const chooseMethod = (data: Uint8Array): { method: CompressionMethod; payload: Uint8Array } => {
  let best: { method: CompressionMethod; payload: Uint8Array } | undefined;
  for (const method of AUTO_CANDIDATES) {
    let payload: Uint8Array;
    try {
      payload = encodePayload(data, method);
    } catch (error) {
      if (error instanceof HuffmanLayoutError) continue;
      throw error;
    }
    if (best === undefined || payload.length < best.payload.length) best = { method, payload };
  }

  if (best !== undefined && L5CC_HEADER_SIZE + best.payload.length <= data.length) return best;
  return { method: CompressionMethod.None, payload: data };
};

export const compressL5CC = (data: Uint8Array, method?: CompressionMethod): Uint8Array => {
  if (data.length > 0x1FFFFFFF) throw new RangeError(`data is ${data.length} bytes; the L5CC size field holds at most ${0x1FFFFFFF}`);

  const chosen = method === undefined ? chooseMethod(data) : { method, payload: encodePayload(data, method) };
  const out = new Uint8Array(L5CC_HEADER_SIZE + chosen.payload.length);
  new DataView(out.buffer, out.byteOffset, out.byteLength).setUint32(0, data.length * 8 + chosen.method, true);
  out.set(chosen.payload, L5CC_HEADER_SIZE);
  return out;
};
