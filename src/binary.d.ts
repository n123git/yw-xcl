import type { DecoderLike, EncoderLike } from './strencode.d.ts';

export class Coverage {
  mark(start: number, length: number, type?: 'data' | 'pad'): void;
  gaps(size: number): [number, number][];
}

export interface BinaryReaderAt {
  u8(offset: number): number;
  i8(offset: number): number;
  u16(offset: number): number;
  i16(offset: number): number;
  u32(offset: number): number;
  i32(offset: number): number;
  f32(offset: number): number;
}

export class BinaryReader {
  constructor(buf: Uint8Array, base?: number, tracker?: Coverage | null);
  buf: Uint8Array;
  base: number;
  tracker: Coverage | null;
  pos: number;
  readonly length: number;
  readonly remaining: number;
  readonly eof: boolean;
  readonly at: BinaryReaderAt;
  seek(pos: number): this;
  skip(length: number): this;
  align(alignment: number): this;
  bytes(length: number): Uint8Array;
  cstring(encoding?: DecoderLike): string;
  sub(offset: number, length: number): BinaryReader;
  u8(): number;
  i8(): number;
  u16(): number;
  i16(): number;
  u32(): number;
  i32(): number;
  f32(): number;
}

export interface BinaryWriterAt {
  u8(offset: number, value: number): BinaryWriter;
  i8(offset: number, value: number): BinaryWriter;
  u16(offset: number, value: number): BinaryWriter;
  i16(offset: number, value: number): BinaryWriter;
  u32(offset: number, value: number): BinaryWriter;
  i32(offset: number, value: number): BinaryWriter;
  f32(offset: number, value: number): BinaryWriter;
}

export class BinaryWriter {
  constructor(capacity?: number);
  pos: number;
  readonly length: number;
  readonly at: BinaryWriterAt;
  u8(value: number): this;
  i8(value: number): this;
  u16(value: number): this;
  i16(value: number): this;
  u32(value: number): this;
  i32(value: number): this;
  f32(value: number): this;
  bytes(value: Uint8Array): this;
  align(alignment: number, fill?: number): this;
  cstring(value: string, encoding?: EncoderLike): this;
  reserveU32(): number;
  patchU32(offset: number, value: number): BinaryWriter;
  finish(): Uint8Array;
}
