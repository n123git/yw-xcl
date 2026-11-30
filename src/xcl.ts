import { BinaryReader, BinaryWriter } from './binary.js';
import { FormatMismatch, UnexpectedEOFError, UnsupportedDataError, ValidityError } from './error.js';
import { toHexU32 } from './numconv.js';
import { computeXCLCellSize, detectXCLGame, rebuildAccelerationXCL, validateAccelerationXCL } from './acceleration.ts';
import type { XCLGame, XCLValidateOptions } from './acceleration.ts';
import {
  surfaceTagHash,
  surfaceTagHashes,
  surfaceTagLabel,
  surfaceTagName,
  type XCLSurfaceTagName,
} from './surface-tags.ts';

export enum XCLVersion {
  V1 = 1,
  V2 = 2,
}

export const xclVersionNames: Record<XCLVersion, 'V1' | 'V2'> = {
  [XCLVersion.V1]: 'V1',
  [XCLVersion.V2]: 'V2',
};

export enum XCLChunkType {
  Geometry = 1,
  Surface = 2,
  CollAttr = 3,
  Acceleration = 4,
  Segments = 5,
}

export const xclChunkTypeNames: Record<XCLChunkType, string> = {
  [XCLChunkType.Geometry]: 'geometry',
  [XCLChunkType.Surface]: 'surface',
  [XCLChunkType.CollAttr]: 'collAttr',
  [XCLChunkType.Acceleration]: 'acceleration',
  [XCLChunkType.Segments]: 'segments',
};

export const V1_HEADER_SIZE = 0x60;
export const V2_HEADER_SIZE = 0x18;
export const V2_CHUNK_ENTRY_SIZE = 0x0C;
export const XCL_EMPTY_SIZE = 0x60;

export const XCL_JSON_VERSION = 1;
export interface XCLVertex {
  x: number;
  y: number;
  z: number;
}

export interface XCLTriangle {
  v0: number;
  v1: number;
  v2: number;
  zoneIndex: number;
  collAttrIndex: number;
  pad: number;
}

export interface XCLSurfaceTag {
  tag: number;
  value: number;
}

export interface XCLZone {
  firstRow: number;
  rowCount: number;
}

export interface XCLCollAttrDesc {
  nameHash: number;
  groupHash: number;
  meshClass: number;
}

export interface XCLSpan {
  start: number;
  end: number;
}

export interface XCLRunSlot {
  floorRuns: [XCLSpan, XCLSpan];
  wallRuns: [XCLSpan, XCLSpan];
}

export interface XCLCell {
  listStart: number;
  listCount: number;
  runSlotIndex: number;
  pad: number;
}

export interface XCLSegment {
  nameHash: number;
  collAttrIndices: number[];
}

export interface XCLSegmentData {
  segments: XCLSegment[];
  pad: Uint8Array; // see spec @ https://ykw-modding.github.io/yo-docs/modding-resources/file-formats/xcl.html for info
  tailPad: Uint8Array;
}

export interface XCLAABB {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

export interface XCLCellSize {
  x: number;
  z: number;
}

export interface XCLDocument {
  version: XCLVersion;
  empty: boolean;
  cellCols: number;
  cellRows: number;
  aabb: XCLAABB;
  cellSize: XCLCellSize;
  vertices: XCLVertex[];
  triangles: XCLTriangle[];
  surfaceTags: XCLSurfaceTag[];
  remap: number[];
  zones: XCLZone[];
  collAttrs: XCLCollAttrDesc[];
  runSlots: XCLRunSlot[];
  cells: XCLCell[];
  triIndices: number[];
  segmentData?: XCLSegmentData;
}

export interface XCLChunk {
  type: XCLChunkType;
  offset: number;
  size: number;
}

export interface XCLInfo {
  version: XCLVersion;
  empty: boolean;
  chunks: XCLChunk[];
  vertexCount: number;
  triangleCount: number;
  surfaceTagCount: number;
  remapRowCount: number;
  zoneCount: number;
  collAttrDescCount: number;
  runSlotCount: number;
  cellCount: number;
  cellCols: number;
  cellRows: number;
  triIndexCount: number;
  segmentCount: number;
}

export enum XCLIssueSeverity {
  Error = 'error',
  Warning = 'warning',
}

export interface XCLIssue {
  severity: XCLIssueSeverity;
  message: string;
}

export interface XCLConvertOptions {
  dropSegments?: boolean;
  game?: XCLGame;
  attrGroup?: (attr: XCLCollAttrDesc, index: number) => number;
  allowUnsupportedGameVersion?: boolean;
}

const align4 = (value: number): number => (value + 3) & ~3;
const ensureRange = (offset: number, length: number, limit: number, what: string): void => {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || offset + length > limit) throw new FormatMismatch(`${what} is out of bounds (${offset} + ${length} > ${limit})`)
}

const pushWarning = (warnings: XCLIssue[], message: string): void => void warnings.push({ severity: XCLIssueSeverity.Warning, message });
const createEmpty = (): XCLDocument => ({
  version: XCLVersion.V1,
  empty: true,
  cellCols: 0,
  cellRows: 0,
  aabb: { minX: 0, minZ: 0, maxX: 0, maxZ: 0 },
  cellSize: { x: 0, z: 0 },
  vertices: [],
  triangles: [],
  surfaceTags: [],
  remap: [],
  zones: [],
  collAttrs: [],
  runSlots: [],
  cells: [],
  triIndices: [],
});

interface XCLV1Fields {
  dataCount: number;
  zero: number;
  dataSize: number;
  reserved: number;
  triBufferOffset: number;
  vertexCount: number;
  triangleCount: number;
  geometrySize: number;
  remapArrayOffset: number;
  zoneTableOffset: number;
  surfaceTagCount: number;
  remapRowCount: number;
  zoneCount: number;
  collAttrDescCount: number;
  collAttrDescOffset: number;
  collAttrDescEnd: number;
  runSlotCount: number;
  cellGridOffset: number;
  cellCount: number;
  triIndexListOffset: number;
  triIndexCount: number;
  cellCols: number;
  cellRows: number;
  aabb: XCLAABB;
  cellSize: XCLCellSize;
}

interface XCLV2Fields {
  reserved: number;
  dataCount: number;
  dataSize: number;
  rawDataOffset: number;
  chunkTableOffset: number;
  chunkEntrySize: number;
  chunkCount: number;
  chunkDataOffset: number;
  chunkDataEnd: number;
}

const readV1Fields = (reader: BinaryReader): XCLV1Fields => ({
  dataCount: reader.at.u16(0x00),
  zero: reader.at.u16(0x02),
  dataSize: reader.at.u32(0x04),
  reserved: reader.at.u32(0x08),
  triBufferOffset: reader.at.u32(0x0C),
  vertexCount: reader.at.u16(0x10),
  triangleCount: reader.at.u16(0x12),
  geometrySize: reader.at.u32(0x14),
  remapArrayOffset: reader.at.u32(0x18),
  zoneTableOffset: reader.at.u32(0x1C),
  surfaceTagCount: reader.at.u16(0x20),
  remapRowCount: reader.at.u16(0x22),
  zoneCount: reader.at.u16(0x24),
  collAttrDescCount: reader.at.u16(0x26),
  collAttrDescOffset: reader.at.u32(0x28),
  collAttrDescEnd: reader.at.u32(0x2C),
  runSlotCount: reader.at.u32(0x30),
  cellGridOffset: reader.at.u32(0x34),
  cellCount: reader.at.u32(0x38),
  triIndexListOffset: reader.at.u32(0x3C),
  triIndexCount: reader.at.u16(0x40),
  cellCols: reader.at.u16(0x42),
  cellRows: reader.at.u32(0x44),
  aabb: {
    minX: reader.at.f32(0x48),
    minZ: reader.at.f32(0x4C),
    maxX: reader.at.f32(0x50),
    maxZ: reader.at.f32(0x54),
  },
  cellSize: {
    x: reader.at.f32(0x58),
    z: reader.at.f32(0x5C),
  },
});

const readV2Fields = (reader: BinaryReader): XCLV2Fields => ({
  reserved: reader.at.u16(0x00),
  dataCount: reader.at.u16(0x02),
  dataSize: reader.at.u32(0x04),
  rawDataOffset: reader.at.u32(0x08),
  chunkTableOffset: reader.at.u16(0x0C),
  chunkEntrySize: reader.at.u16(0x0E),
  chunkCount: reader.at.u16(0x10),
  chunkDataOffset: reader.at.u16(0x12),
  chunkDataEnd: reader.at.u32(0x14),
});

const readVertices = (reader: BinaryReader, offset: number, count: number): XCLVertex[] => {
  ensureRange(offset, count * 0x0C, reader.length, 'vertex buffer');
  const out: XCLVertex[] = new Array(count);
  for (let i = 0; i < count; i++) {
    const at = offset + i * 0x0C;
    out[i] = { x: reader.at.f32(at), y: reader.at.f32(at + 4), z: reader.at.f32(at + 0x08) };
  };
  return out;
};

const readTriangles = (reader: BinaryReader, offset: number, count: number): XCLTriangle[] => {
  ensureRange(offset, count * 0x0C, reader.length, 'triangle buffer');
  const out: XCLTriangle[] = new Array(count);
  for (let i = 0; i < count; i++) {
    const at = offset + i * 0x0C;
    out[i] = {
      v0: reader.at.u16(at),
      v1: reader.at.u16(at + 0x02),
      v2: reader.at.u16(at + 0x04),
      zoneIndex: reader.at.u16(at + 0x06),
      collAttrIndex: reader.at.u16(at + 0x08),
      pad: reader.at.u16(at + 0x0A),
    };
  }
  return out;
};

const readSurfaceTags = (reader: BinaryReader, offset: number, count: number): XCLSurfaceTag[] => {
  ensureRange(offset, count * 0x08, reader.length, 'surface tag table');
  const out: XCLSurfaceTag[] = new Array(count);
  for (let i = 0; i < count; i++) {
    const at = offset + i * 0x08;
    out[i] = { tag: reader.at.u32(at), value: reader.at.u32(at + 4) };
  }
  return out;
};

const readU16Array = (reader: BinaryReader, offset: number, count: number, what: string): number[] => {
  ensureRange(offset, count * 0x02, reader.length, what);
  const out: number[] = new Array(count);
  for (let i = 0; i < count; i++) out[i] = reader.at.u16(offset + i * 0x02);
  return out;
};

const readZones = (reader: BinaryReader, offset: number, count: number): XCLZone[] => {
  ensureRange(offset, count * 0x04, reader.length, 'surface zone table');
  const out: XCLZone[] = new Array(count);
  for (let i = 0; i < count; i++) {
    const at = offset + i * 0x04;
    out[i] = { firstRow: reader.at.u16(at), rowCount: reader.at.u16(at + 0x02) };
  }
  return out;
};

const readCollAttrs = (reader: BinaryReader, offset: number, count: number): XCLCollAttrDesc[] => {
  ensureRange(offset, count * 0x0C, reader.length, 'collision attribute descriptors');
  const out: XCLCollAttrDesc[] = new Array(count);
  for (let i = 0; i < count; i++) {
    const at = offset + i * 0x0C;
    out[i] = { nameHash: reader.at.u32(at), groupHash: reader.at.u32(at + 4), meshClass: reader.at.u32(at + 0x08) };
  }
  return out;
};

const readRunSlots = (reader: BinaryReader, offset: number, count: number): XCLRunSlot[] => {
  ensureRange(offset, count * 0x10, reader.length, 'run slots');
  const out: XCLRunSlot[] = new Array(count);
  for (let i = 0; i < count; i++) {
    const at = offset + i * 0x10;
    const span = (spanAt: number): XCLSpan => ({ start: reader.at.u16(spanAt), end: reader.at.u16(spanAt + 0x02) });
    out[i] = {
      floorRuns: [span(at), span(at + 0x04)],
      wallRuns: [span(at + 0x08), span(at + 0x0C)],
    };
  }
  return out;
};

const readCells = (reader: BinaryReader, offset: number, count: number): XCLCell[] => {
  ensureRange(offset, count * 0x08, reader.length, 'cell grid');
  const out: XCLCell[] = new Array(count);
  for (let i = 0; i < count; i++) {
    const at = offset + i * 0x08;
    out[i] = {
      listStart: reader.at.u16(at),
      listCount: reader.at.u16(at + 0x02),
      runSlotIndex: reader.at.u16(at + 0x04),
      pad: reader.at.u16(at + 0x06),
    };
  }
  return out;
};

interface XCLSegmentFields {
  segmentOffset: number;
  segmentCount: number;
  attrRefCount: number;
  reserved: number;
  hashArraySize: number;
  countsOffset: number;
}

function readSegmentData(data: Uint8Array, reader: BinaryReader, rawDataOffset: number, fields: XCLSegmentFields, warnings: XCLIssue[]): XCLSegmentData {
  const base = rawDataOffset + fields.segmentOffset;
  const segmentCount = fields.segmentCount;
  const attrRefCount = fields.attrRefCount;
  ensureRange(base, segmentCount * 0x04 + attrRefCount * 0x02, data.length, 'segment data');

  if (fields.reserved !== 0) pushWarning(warnings, `TypeID 5 reserved field is ${fields.reserved}, expected 0`);
  if (fields.hashArraySize !== segmentCount * 0x04) pushWarning(warnings, `TypeID 5 hash array size is ${fields.hashArraySize}, expected ${segmentCount * 0x04}`);
  const expectedCountsOffset = segmentCount * 0x04 + attrRefCount * 0x02 + (attrRefCount & 1 ? 2 : 0);
  if (fields.countsOffset !== expectedCountsOffset) pushWarning(warnings, `TypeID 5 counts offset is ${fields.countsOffset}, expected ${expectedCountsOffset}`);
  const hashes: number[] = new Array(segmentCount);
  for (let i = 0; i < segmentCount; i++) hashes[i] = reader.at.u32(base + i * 0x04);
  const indices = readU16Array(reader, base + segmentCount * 0x04, attrRefCount, 'segment collAttr indices');

  const padStart = base + segmentCount * 0x04 + attrRefCount * 0x02;
  const padLength = attrRefCount & 1 ? 2 : 0;
  ensureRange(padStart, padLength, data.length, 'segment padding');
  const pad = Uint8Array.from(data.subarray(padStart, padStart + padLength));

  const countsStart = base + fields.countsOffset;
  ensureRange(countsStart, segmentCount * 0x02, data.length, 'segment attribute counts');
  const counts: number[] = new Array(segmentCount);
  for (let i = 0; i < segmentCount; i++) counts[i] = reader.at.u16(countsStart + i * 0x02);

  const tailStart = countsStart + segmentCount * 0x02;
  const tailLength = segmentCount & 1 ? 2 : 0;
  ensureRange(tailStart, tailLength, data.length, 'segment tail padding');
  const tailPad = Uint8Array.from(data.subarray(tailStart, tailStart + tailLength));

  let total = 0;
  for (const count of counts) total += count;
  if (total !== attrRefCount) throw new FormatMismatch(`segment attribute counts sum to ${total}, header says ${attrRefCount}`);

  let cursor = 0;
  const segments: XCLSegment[] = new Array(segmentCount);
  for (let i = 0; i < segmentCount; i++) {
    const count = counts[i];
    segments[i] = { nameHash: hashes[i], collAttrIndices: indices.slice(cursor, cursor + count) };
    cursor += count;
  }

  return { segments, pad, tailPad };
};

const readV1 = (data: Uint8Array, reader: BinaryReader, warnings: XCLIssue[]): XCLDocument => {
  if (data.length < V1_HEADER_SIZE) throw new UnexpectedEOFError(`V1 header needs ${V1_HEADER_SIZE} bytes`);
  const header = readV1Fields(reader);
  const base = V1_HEADER_SIZE;

  if (header.dataCount !== 1) pushWarning(warnings, `V1 data count is ${header.dataCount}, expected 1`);
  if (header.zero !== 0) pushWarning(warnings, `V1 reserved u16 at 0x02 is ${header.zero}, expected 0`);
  if (header.reserved !== 0) pushWarning(warnings, `V1 reserved u32 at 0x08 is ${header.reserved}, expected 0`);
  if (header.dataSize !== data.length - V1_HEADER_SIZE) pushWarning(warnings, `V1 data size is ${header.dataSize}, expected ${data.length - V1_HEADER_SIZE}`);
  if (header.cellCount !== header.cellCols * header.cellRows) pushWarning(warnings, `V1 cell count is ${header.cellCount}, but the grid is ${header.cellCols} x ${header.cellRows}`);

  return {
    version: XCLVersion.V1,
    empty: false,
    cellCols: header.cellCols,
    cellRows: header.cellRows,
    aabb: header.aabb,
    cellSize: header.cellSize,
    vertices: readVertices(reader, base, header.vertexCount),
    triangles: readTriangles(reader, base + header.triBufferOffset, header.triangleCount),
    surfaceTags: readSurfaceTags(reader, base + header.geometrySize, header.surfaceTagCount),
    remap: readU16Array(reader, base + header.remapArrayOffset, header.remapRowCount, 'remap array'),
    zones: readZones(reader, base + header.zoneTableOffset, header.zoneCount),
    collAttrs: readCollAttrs(reader, base + header.collAttrDescOffset, header.collAttrDescCount),
    runSlots: readRunSlots(reader, base + header.collAttrDescEnd, header.runSlotCount),
    cells: readCells(reader, base + header.cellGridOffset, header.cellCount),
    triIndices: readU16Array(reader, base + header.triIndexListOffset, header.triIndexCount, 'triangle-index list'),
  };
};

const readV2 = (data: Uint8Array, reader: BinaryReader, warnings: XCLIssue[]): XCLDocument => {
  if (data.length < V2_HEADER_SIZE) throw new UnexpectedEOFError(`V2 header needs ${V2_HEADER_SIZE} bytes`);
  const header = readV2Fields(reader);

  if (header.chunkEntrySize !== V2_CHUNK_ENTRY_SIZE) throw new FormatMismatch(`V2 chunk entry size is ${header.chunkEntrySize}, expected ${V2_CHUNK_ENTRY_SIZE}`);
  if (header.chunkTableOffset < V2_HEADER_SIZE) throw new FormatMismatch(`V2 chunk table starts at ${header.chunkTableOffset}, inside the ${V2_HEADER_SIZE}-byte header`);
  if (header.chunkDataOffset < header.chunkTableOffset + header.chunkCount * V2_CHUNK_ENTRY_SIZE) throw new FormatMismatch(`V2 chunk data starts at ${header.chunkDataOffset}, overlapping the chunk table`);
  if (header.rawDataOffset < header.chunkDataOffset) throw new FormatMismatch(`V2 raw data offset ${header.rawDataOffset} is before chunk data offset ${header.chunkDataOffset}`);
  if (header.chunkDataEnd !== header.rawDataOffset) throw new FormatMismatch(`V2 chunk data end is ${header.chunkDataEnd}, but raw data starts at ${header.rawDataOffset}`);
  
  if (header.reserved !== 0) pushWarning(warnings, `V2 reserved field is ${header.reserved}, expected 0`);
  if (header.dataCount !== 1) pushWarning(warnings, `V2 data count is ${header.dataCount}, expected 1`);
  if (header.dataSize !== data.length - V2_HEADER_SIZE)  pushWarning(warnings, `V2 data size is ${header.dataSize}, expected ${data.length - V2_HEADER_SIZE}`);
  
  if (header.chunkTableOffset !== V2_HEADER_SIZE) pushWarning(warnings, `V2 chunk table starts at ${header.chunkTableOffset}, expected ${V2_HEADER_SIZE}`);
  const expectedChunkDataOffset = header.chunkTableOffset + header.chunkCount * V2_CHUNK_ENTRY_SIZE;
  if (header.chunkDataOffset !== expectedChunkDataOffset) pushWarning(warnings, `V2 chunk data starts at ${header.chunkDataOffset}, expected ${expectedChunkDataOffset}`);
  ensureRange(header.chunkTableOffset, header.chunkCount * V2_CHUNK_ENTRY_SIZE, data.length, 'chunk table');

  const chunks: XCLChunk[] = [];
  const byType = new Map<number, XCLChunk>();
  const ranges: Array<{ start: number; end: number; type: number }> = [];

  for (let i = 0; i < header.chunkCount; i++) {
    const at = header.chunkTableOffset + i * V2_CHUNK_ENTRY_SIZE;
    const type = reader.at.u16(at);
    const offset = reader.at.u32(at + 0x02);
    const reserved = reader.at.u16(at + 0x06);
    const size = reader.at.u32(at + 0x08);
    const absolute = header.chunkDataOffset + offset;
    ensureRange(absolute, size, data.length, `TypeID ${type} chunk`);
    if (type < XCLChunkType.Geometry || type > XCLChunkType.Segments) throw new UnsupportedDataError(`V2 XCL has an unsupported TypeID ${type} chunk`);
    if (byType.has(type)) throw new FormatMismatch(`V2 XCL has more than one TypeID ${type} chunk`);
    if (reserved !== 0) pushWarning(warnings, `TypeID ${type} chunk entry reserved field is ${reserved}, expected 0`);
    const chunk: XCLChunk = { type: type as XCLChunkType, offset: absolute, size };
    chunks.push(chunk);
    byType.set(type, chunk);
    ranges.push({ start: absolute, end: absolute + size, type });
  }

  ranges.sort((a, b) => a.start - b.start);
  let chunkCursor = header.chunkDataOffset;
  for (const range of ranges) {
    if (range.start !== chunkCursor) throw new FormatMismatch(`TypeID ${range.type} chunk starts at ${range.start}, expected ${chunkCursor}`);
    chunkCursor = range.end;
  }
  if (chunkCursor !== header.rawDataOffset) throw new FormatMismatch(`chunk data ends at ${chunkCursor}, but raw data starts at ${header.rawDataOffset}`);

  const requireChunk = (type: XCLChunkType, minSize: number): XCLChunk => {
    const chunk = byType.get(type);
    if (!chunk) throw new FormatMismatch(`V2 XCL is missing the TypeID ${type} chunk`);
    if (chunk.size < minSize) throw new FormatMismatch(`TypeID ${type} chunk is ${chunk.size} bytes, expected at least ${minSize}`);
    return chunk;
  };

  const geometryChunk = requireChunk(XCLChunkType.Geometry, 0x0C);
  const gridChunk = requireChunk(XCLChunkType.Surface, 0x14);
  const collAttrChunk = requireChunk(XCLChunkType.CollAttr, 0x08);
  const accelerationChunk = requireChunk(XCLChunkType.Acceleration, 0x34);
  const segmentsChunk = byType.get(XCLChunkType.Segments);
  if (segmentsChunk && segmentsChunk.size < 0x10) throw new FormatMismatch(`TypeID 5 chunk is ${segmentsChunk.size} bytes, expected at least 16`);

  const at1 = geometryChunk.offset;
  if (reader.at.u32(at1) !== 0) pushWarning(warnings, `TypeID 1 reserved field is ${reader.at.u32(at1)}, expected 0`);
  const vertexCount = reader.at.u16(at1 + 0x08);
  const triangleCount = reader.at.u16(at1 + 0x0A);
  const vertexBufferSize = reader.at.u32(at1 + 0x04);
  if (vertexBufferSize !== vertexCount * 0x0C) pushWarning(warnings, `TypeID 1 vertex buffer size is ${vertexBufferSize}, expected ${vertexCount * 0x0C}`);

  const at2 = gridChunk.offset;
  const geometrySize = reader.at.u32(at2);
  const remapArrayOffset = reader.at.u32(at2 + 0x04);
  const zoneTableOffset = reader.at.u32(at2 + 0x08);
  const surfaceTagCount = reader.at.u16(at2 + 0x0C);
  const remapRowCount = reader.at.u16(at2 + 0x0E);
  const zoneCount = reader.at.u32(at2 + 0x10);
  const remapPad = remapRowCount & 1 ? 2 : 0;

  if (geometrySize !== vertexCount * 0x0C + triangleCount * 0x0C) pushWarning(warnings, `TypeID 2 geometry size is ${geometrySize}, expected ${vertexCount * 0x0C + triangleCount * 0x0C}`);
  if (remapArrayOffset !== geometrySize + surfaceTagCount * 0x08) pushWarning(warnings, `TypeID 2 remap offset is ${remapArrayOffset}, expected ${geometrySize + surfaceTagCount * 0x08}`);
  if (zoneTableOffset !== remapArrayOffset + remapRowCount * 0x02 + remapPad) pushWarning(warnings, `TypeID 2 zone table offset is ${zoneTableOffset}, expected ${remapArrayOffset + remapRowCount * 0x02 + remapPad}`);

  const at3 = collAttrChunk.offset;
  const collAttrDescCount = reader.at.u32(at3);
  const collAttrDescOffset = reader.at.u32(at3 + 0x04);

  const at4 = accelerationChunk.offset;
  const collAttrDescEnd = reader.at.u32(at4);
  const runSlotCount = reader.at.u32(at4 + 0x04);
  const cellGridOffset = reader.at.u32(at4 + 0x08);
  const cellCount = reader.at.u32(at4 + 0x0C);
  const triIndexListOffset = reader.at.u32(at4 + 0x10);
  const triIndexCount = reader.at.u16(at4 + 0x14);
  const cellCols = reader.at.u16(at4 + 0x16);
  const cellRows = reader.at.u32(at4 + 0x18);

  if (cellCount !== cellCols * cellRows) pushWarning(warnings, `V2 cell count is ${cellCount}, but the grid is ${cellCols} x ${cellRows}`);

  if (collAttrDescEnd !== collAttrDescOffset + collAttrDescCount * 0x0C) pushWarning(warnings, `TypeID 4 collision attribute end is ${collAttrDescEnd}, expected ${collAttrDescOffset + collAttrDescCount * 0x0C}`);
  if (cellGridOffset !== collAttrDescEnd + runSlotCount * 0x10) pushWarning(warnings, `TypeID 4 cell grid offset is ${cellGridOffset}, expected ${collAttrDescEnd + runSlotCount * 0x10}`);
  if (triIndexListOffset !== cellGridOffset + cellCount * 0x08) pushWarning(warnings, `TypeID 4 triangle-index offset is ${triIndexListOffset}, expected ${cellGridOffset + cellCount * 0x08}`);

  const rawDataOffset = header.rawDataOffset;
  ensureRange(rawDataOffset, 0, data.length, 'raw data offset');

  let segmentData: XCLSegmentData | undefined;
  if (segmentsChunk) {
    const at5 = segmentsChunk.offset;
    segmentData = readSegmentData(data, reader, rawDataOffset, {
      segmentOffset: reader.at.u32(at5),
      segmentCount: reader.at.u16(at5 + 0x04),
      attrRefCount: reader.at.u16(at5 + 0x06),
      reserved: reader.at.u16(at5 + 0x08),
      hashArraySize: reader.at.u16(at5 + 0x0A),
      countsOffset: reader.at.u32(at5 + 0x0C),
    }, warnings);
  }

  return {
    version: XCLVersion.V2,
    empty: false,
    cellCols,
    cellRows,
    aabb: {
      minX: reader.at.f32(at4 + 0x1C),
      minZ: reader.at.f32(at4 + 0x20),
      maxX: reader.at.f32(at4 + 0x24),
      maxZ: reader.at.f32(at4 + 0x28),
    },
    cellSize: {
      x: reader.at.f32(at4 + 0x2C),
      z: reader.at.f32(at4 + 0x30),
    },
    vertices: readVertices(reader, rawDataOffset, vertexCount),
    triangles: readTriangles(reader, rawDataOffset + vertexCount * 0x0C, triangleCount),
    surfaceTags: readSurfaceTags(reader, rawDataOffset + geometrySize, surfaceTagCount),
    remap: readU16Array(reader, rawDataOffset + remapArrayOffset, remapRowCount, 'remap array'),
    zones: readZones(reader, rawDataOffset + zoneTableOffset, zoneCount),
    collAttrs: readCollAttrs(reader, rawDataOffset + collAttrDescOffset, collAttrDescCount),
    runSlots: readRunSlots(reader, rawDataOffset + collAttrDescEnd, runSlotCount),
    cells: readCells(reader, rawDataOffset + cellGridOffset, cellCount),
    triIndices: readU16Array(reader, rawDataOffset + triIndexListOffset, triIndexCount, 'triangle-index list'),
    ...(segmentData ? { segmentData } : {}),
  };
};

export const readXCL = (data: Uint8Array, warnings: XCLIssue[] = []): XCLDocument => {
  if (data.length < 4) throw new UnexpectedEOFError(`XCL needs at least 4 bytes, got ${data.length}`);

  const reader = new BinaryReader(data);
  const first = reader.at.u16(0x00);
  const second = reader.at.u16(0x02);

  if (first === 0 && second === 0) {
    if (data.length !== XCL_EMPTY_SIZE) throw new FormatMismatch(`empty XCL is ${XCL_EMPTY_SIZE} bytes, got ${data.length}`);
    if (data.some(byte => byte !== 0)) throw new FormatMismatch('empty XCL must be 96 zero bytes');
    return createEmpty();
  }

  if (first === 1) return readV1(data, reader, warnings);
  if (second === 1) return readV2(data, reader, warnings);
  throw new FormatMismatch(`not an XCL file (first u16s are ${first}, ${second})`);
};

interface XCLLayout {
  dataOffset: number;
  vertices: number;
  triangles: number;
  surfaceTags: number;
  remap: number;
  zones: number;
  collAttrs: number;
  runSlots: number;
  cells: number;
  triIndices: number;
  triIndicesSize: number;
  segments: number | null;
  segmentSize: number;
  fileSize: number;
}

const computeLayout = (doc: XCLDocument): XCLLayout => {
  const vertexCount = doc.vertices.length;
  const triangleCount = doc.triangles.length;
  const surfaceTagCount = doc.surfaceTags.length;
  const remapRowCount = doc.remap.length;
  const zoneCount = doc.zones.length;
  const collAttrDescCount = doc.collAttrs.length;
  const runSlotCount = doc.runSlots.length;
  const cellCount = doc.cells.length;
  const triIndexCount = doc.triIndices.length;

  const segmentData = doc.segmentData;
  const segmentCount = segmentData?.segments.length ?? 0;
  let attrRefCount = 0;
  if (segmentData) for (const segment of segmentData.segments) attrRefCount += segment.collAttrIndices.length;
  const padLength = segmentData?.pad.length ?? 0;
  const tailPadLength = segmentData?.tailPad.length ?? 0;
  const segmentSize = segmentData ? segmentCount * 0x04 + attrRefCount * 0x02 + padLength + segmentCount * 0x02 + tailPadLength : 0;

  let dataOffset: number;
  if (doc.version === XCLVersion.V2) {
    const chunkCount = segmentData ? 5 : 4;
    const chunkDataSize = 0x0C + 0x14 + 0x08 + 0x34 + (segmentData ? 0x10 : 0);
    dataOffset = V2_HEADER_SIZE + chunkCount * V2_CHUNK_ENTRY_SIZE + chunkDataSize;
  } else dataOffset = V1_HEADER_SIZE;

  const vertices = 0;
  const triangles = vertices + vertexCount * 0x0C;
  const surfaceTags = triangles + triangleCount * 0x0C;
  const remap = surfaceTags + surfaceTagCount * 0x08;
  const remapPad = remapRowCount & 1 ? 2 : 0;
  const zones = remap + remapRowCount * 0x02 + remapPad;
  const collAttrs = zones + zoneCount * 0x04;
  const runSlots = collAttrs + collAttrDescCount * 0x0C;
  const cells = runSlots + runSlotCount * 0x10;
  const triIndices = cells + cellCount * 0x08;
  const triIndicesSize = align4((triIndexCount + 2 * cellCount) * 0x02);
  const segments = segmentData ? triIndices + triIndicesSize : null;
  const fileSize = dataOffset + (segments ?? triIndices + triIndicesSize) + (segmentData ? segmentSize : 0);

  return {
    dataOffset,
    vertices,
    triangles,
    surfaceTags,
    remap,
    zones,
    collAttrs,
    runSlots,
    cells,
    triIndices,
    triIndicesSize,
    segments,
    segmentSize,
    fileSize,
  };
};

const writeV1Header = (writer: BinaryWriter, doc: XCLDocument, layout: XCLLayout): void => {
  const vertexCount = doc.vertices.length;
  const triangleCount = doc.triangles.length;

  writer.u16(1);
  writer.u16(0);
  writer.u32(layout.fileSize - V1_HEADER_SIZE);
  writer.u32(0);
  writer.u32(vertexCount * 0x0C);
  writer.u16(vertexCount);
  writer.u16(triangleCount);
  writer.u32(vertexCount * 0x0C + triangleCount * 0x0C);
  writer.u32(layout.remap);
  writer.u32(layout.zones);
  writer.u16(doc.surfaceTags.length);
  writer.u16(doc.remap.length);
  writer.u16(doc.zones.length);
  writer.u16(doc.collAttrs.length);
  writer.u32(layout.collAttrs);
  writer.u32(layout.runSlots);
  writer.u32(doc.runSlots.length);
  writer.u32(layout.cells);
  writer.u32(doc.cells.length);
  writer.u32(layout.triIndices);
  writer.u16(doc.triIndices.length);
  writer.u16(doc.cellCols);
  writer.u32(doc.cellRows);
  writer.f32(doc.aabb.minX);
  writer.f32(doc.aabb.minZ);
  writer.f32(doc.aabb.maxX);
  writer.f32(doc.aabb.maxZ);
  writer.f32(doc.cellSize.x);
  writer.f32(doc.cellSize.z);
};

const writeV2HeaderAndChunks = (writer: BinaryWriter, doc: XCLDocument, layout: XCLLayout): void => {
  const vertexCount = doc.vertices.length;
  const triangleCount = doc.triangles.length;
  const hasSegments = doc.segmentData !== undefined;
  const chunkCount = hasSegments ? 5 : 4;
  const chunkDataOffset = V2_HEADER_SIZE + chunkCount * V2_CHUNK_ENTRY_SIZE;

  writer.u16(0);
  writer.u16(1);
  writer.u32(layout.fileSize - V2_HEADER_SIZE);
  writer.u32(layout.dataOffset);
  writer.u16(V2_HEADER_SIZE);
  writer.u16(V2_CHUNK_ENTRY_SIZE);
  writer.u16(chunkCount);
  writer.u16(chunkDataOffset);
  writer.u32(layout.dataOffset);

  const sizes = [0x0C, 0x14, 0x08, 0x34, 0x10];
  let chunkOffset = 0x00;
  for (let i = 0; i < chunkCount; i++) {
    writer.u16(i + 1);
    writer.u32(chunkOffset);
    writer.u16(0);
    writer.u32(sizes[i]);
    chunkOffset += sizes[i];
  }

  writer.u32(0);
  writer.u32(vertexCount * 0x0C);
  writer.u16(vertexCount);
  writer.u16(triangleCount);

  writer.u32(vertexCount * 0x0C + triangleCount * 0x0C);
  writer.u32(layout.remap);
  writer.u32(layout.zones);
  writer.u16(doc.surfaceTags.length);
  writer.u16(doc.remap.length);
  writer.u32(doc.zones.length);

  writer.u32(doc.collAttrs.length);
  writer.u32(layout.collAttrs);

  writer.u32(layout.runSlots);
  writer.u32(doc.runSlots.length);
  writer.u32(layout.cells);
  writer.u32(doc.cells.length);
  writer.u32(layout.triIndices);
  writer.u16(doc.triIndices.length);
  writer.u16(doc.cellCols);
  writer.u32(doc.cellRows);
  writer.f32(doc.aabb.minX);
  writer.f32(doc.aabb.minZ);
  writer.f32(doc.aabb.maxX);
  writer.f32(doc.aabb.maxZ);
  writer.f32(doc.cellSize.x);
  writer.f32(doc.cellSize.z);

  if (doc.segmentData) {
    let attrRefCount = 0;
    for (const segment of doc.segmentData.segments) attrRefCount += segment.collAttrIndices.length;
    const countsOffset = doc.segmentData.segments.length * 0x04 + attrRefCount * 0x02 + doc.segmentData.pad.length;
    writer.u32(layout.segments ?? 0);
    writer.u16(doc.segmentData.segments.length);
    writer.u16(attrRefCount);
    writer.u16(0);
    writer.u16(doc.segmentData.segments.length * 0x04);
    writer.u32(countsOffset);
  }
};

const writeRegions = (writer: BinaryWriter, doc: XCLDocument, layout: XCLLayout): void => {
  if (writer.pos !== layout.dataOffset) throw new Error(`writer is at ${writer.pos}, expected raw data at ${layout.dataOffset}`);
  for (const vertex of doc.vertices) {
    writer.f32(vertex.x);
    writer.f32(vertex.y);
    writer.f32(vertex.z);
  }

  for (const triangle of doc.triangles) {
    writer.u16(triangle.v0);
    writer.u16(triangle.v1);
    writer.u16(triangle.v2);
    writer.u16(triangle.zoneIndex);
    writer.u16(triangle.collAttrIndex);
    writer.u16(triangle.pad);
  }

  for (const tag of doc.surfaceTags) {
    writer.u32(tag.tag);
    writer.u32(tag.value);
  }

  for (const row of doc.remap) writer.u16(row);
  if (doc.remap.length & 1) writer.u16(0);

  for (const zone of doc.zones) {
    writer.u16(zone.firstRow);
    writer.u16(zone.rowCount);
  }

  for (const attr of doc.collAttrs) {
    writer.u32(attr.nameHash);
    writer.u32(attr.groupHash);
    writer.u32(attr.meshClass);
  }

  for (const slot of doc.runSlots)
    for (const span of [...slot.floorRuns, ...slot.wallRuns]) {
      writer.u16(span.start);
      writer.u16(span.end);
    }

  for (const cell of doc.cells) {
    writer.u16(cell.listStart);
    writer.u16(cell.listCount);
    writer.u16(cell.runSlotIndex);
    writer.u16(cell.pad);
  }

  for (const index of doc.triIndices) writer.u16(index);
  const triIndexBytes = doc.triIndices.length * 0x02;
  for (let i = triIndexBytes; i < layout.triIndicesSize; i++) writer.u8(0);

  if (doc.segmentData) {
    for (const segment of doc.segmentData.segments) writer.u32(segment.nameHash);
    for (const segment of doc.segmentData.segments)
      for (const index of segment.collAttrIndices) writer.u16(index);
    writer.bytes(doc.segmentData.pad);
    for (const segment of doc.segmentData.segments) writer.u16(segment.collAttrIndices.length);
    writer.bytes(doc.segmentData.tailPad);
  }
};

export const writeXCL = (doc: XCLDocument): Uint8Array => {
  const errors = validateXCL(doc).filter(issue => issue.severity === XCLIssueSeverity.Error);
  if (errors.length > 0) {
    const messages = errors.slice(0, 5).map(issue => issue.message).join('; ');
    throw new ValidityError(`cannot write invalid XCL: ${messages}${errors.length > 5 ? '; ...' : ''}`);
  }

  if (doc.empty) return new Uint8Array(XCL_EMPTY_SIZE);
  const layout = computeLayout(doc);
  const writer = new BinaryWriter(layout.fileSize);

  if (doc.version === XCLVersion.V1) writeV1Header(writer, doc, layout);
  else writeV2HeaderAndChunks(writer, doc, layout);
  writeRegions(writer, doc, layout);
  const output = writer.finish();
  if (output.length !== layout.fileSize) throw new Error(`writer produced ${output.length} bytes, expected ${layout.fileSize}`);
  return output;
};

const emptyInfo = (): XCLInfo => ({
  version: XCLVersion.V1,
  empty: true,
  chunks: [],
  vertexCount: 0,
  triangleCount: 0,
  surfaceTagCount: 0,
  remapRowCount: 0,
  zoneCount: 0,
  collAttrDescCount: 0,
  runSlotCount: 0,
  cellCount: 0,
  cellCols: 0,
  cellRows: 0,
  triIndexCount: 0,
  segmentCount: 0,
});

export const xclInfo = (doc: XCLDocument): XCLInfo => {
  if (doc.empty) return emptyInfo();

  const chunks: XCLChunk[] = [];
  if (doc.version === XCLVersion.V2) {
    const count = doc.segmentData ? 5 : 4;
    const sizes = [0x0C, 0x14, 0x08, 0x34, 0x10];
    let offset = V2_HEADER_SIZE + count * V2_CHUNK_ENTRY_SIZE;
    for (let i = 0; i < count; i++) {
      chunks.push({ type: (i + 1) as XCLChunkType, offset, size: sizes[i] });
      offset += sizes[i];
    }
  }

  return {
    version: doc.version,
    empty: false,
    chunks,
    vertexCount: doc.vertices.length,
    triangleCount: doc.triangles.length,
    surfaceTagCount: doc.surfaceTags.length,
    remapRowCount: doc.remap.length,
    zoneCount: doc.zones.length,
    collAttrDescCount: doc.collAttrs.length,
    runSlotCount: doc.runSlots.length,
    cellCount: doc.cells.length,
    cellCols: doc.cellCols,
    cellRows: doc.cellRows,
    triIndexCount: doc.triIndices.length,
    segmentCount: doc.segmentData?.segments.length ?? 0,
  };
};

const MAX_ISSUES = 500;

export const readXCLInfo = (data: Uint8Array): XCLInfo => xclInfo(readXCL(data));
export const validateXCL = (doc: XCLDocument, options: XCLValidateOptions = {}): XCLIssue[] => {
  const issues: XCLIssue[] = [];
  let omitted = 0;

  const add = (severity: XCLIssueSeverity, message: string): void => {
    if (issues.length < MAX_ISSUES) issues.push({ severity, message });
    else omitted++;
  };
  const error = (message: string): void => add(XCLIssueSeverity.Error, message);
  const warning = (message: string): void => add(XCLIssueSeverity.Warning, message);

  if (doc.empty) {
    if (doc.version !== XCLVersion.V1) error('an empty XCL must report version V1');
    if (doc.cellCols !== 0 || doc.cellRows !== 0) error(`an empty XCL must have a zero-sized cell grid, got ${doc.cellCols} x ${doc.cellRows}`);
    for (const [name, value] of [
      ['AABB minX', doc.aabb.minX],
      ['AABB minZ', doc.aabb.minZ],
      ['AABB maxX', doc.aabb.maxX],
      ['AABB maxZ', doc.aabb.maxZ],
      ['cell size X', doc.cellSize.x],
      ['cell size Z', doc.cellSize.z],
    ] as const) if (value !== 0) error(`an empty XCL must have ${name} 0`);
    if (
      doc.vertices.length ||
      doc.triangles.length ||
      doc.surfaceTags.length ||
      doc.remap.length ||
      doc.zones.length ||
      doc.collAttrs.length ||
      doc.runSlots.length ||
      doc.cells.length ||
      doc.triIndices.length ||
      doc.segmentData
    ) error('an empty XCL must not contain any data');
    return issues;
  }

  const vertexCount = doc.vertices.length;
  const triangleCount = doc.triangles.length;
  const surfaceTagCount = doc.surfaceTags.length;
  const remapRowCount = doc.remap.length;
  const zoneCount = doc.zones.length;
  const collAttrDescCount = doc.collAttrs.length;
  const runSlotCount = doc.runSlots.length;
  const cellCount = doc.cells.length;
  const triIndexCount = doc.triIndices.length;

  if (doc.version === XCLVersion.V1 && doc.segmentData) error('V1 cannot store segment data');
  if (doc.cellCols === 0 || doc.cellRows === 0) error(`cell grid is ${doc.cellCols}x${doc.cellRows}; both dimensions must be non-zero`);
  else if (cellCount !== doc.cellCols * doc.cellRows) error(`cell count is ${cellCount}, but the grid is ${doc.cellCols} x ${doc.cellRows}`);

  for (const [name, value] of [
    ['AABB minX', doc.aabb.minX],
    ['AABB minZ', doc.aabb.minZ],
    ['AABB maxX', doc.aabb.maxX],
    ['AABB maxZ', doc.aabb.maxZ],
    ['cell size X', doc.cellSize.x],
    ['cell size Z', doc.cellSize.z],
  ] as const) if (!Number.isFinite(value)) error(`${name} is not finite`);

  for (let i = 0; i < vertexCount; i++) {
    const vertex = doc.vertices[i];
    if (!Number.isFinite(vertex.x) || !Number.isFinite(vertex.y) || !Number.isFinite(vertex.z)) {
      error(`vertex ${i} has a non-finite coordinate`);
      break;
    }
  }

  if (doc.aabb.minX > doc.aabb.maxX) error('AABB minX is greater than maxX');
  if (doc.aabb.minZ > doc.aabb.maxZ) error('AABB minZ is greater than maxZ');
  if (doc.cellSize.x <= 0) warning('cell size X is not positive');
  if (doc.cellSize.z <= 0) warning('cell size Z is not positive');

  if (vertexCount > 0xFFFF) error(`vertex count ${vertexCount} exceeds the u16 limit`);
  if (triangleCount > 0xFFFF) error(`triangle count ${triangleCount} exceeds the u16 limit`);
  if (surfaceTagCount > 0xFFFF) error(`surface tag count ${surfaceTagCount} exceeds the u16 limit`);
  if (remapRowCount > 0xFFFF) error(`remap row count ${remapRowCount} exceeds the u16 limit`);
  if (triIndexCount > 0xFFFF) error(`triangle index count ${triIndexCount} exceeds the u16 limit`);
  if (doc.cellCols > 0xFFFF) error(`cell column count ${doc.cellCols} exceeds the u16 limit`);
  if (doc.version === XCLVersion.V1) {
    if (zoneCount > 0xFFFF) error(`zone count ${zoneCount} exceeds the u16 limit`);
    if (collAttrDescCount > 0xFFFF) error(`collision attribute count ${collAttrDescCount} exceeds the u16 limit`);
  }

  if (triangleCount > 0 && vertexCount === 0) error('triangles reference an empty vertex buffer');
  if (remapRowCount > 0 && surfaceTagCount === 0) error('remap rows reference an empty surface tag table');
  if (cellCount > 0 && runSlotCount === 0) error('cells reference an empty run slot table');
  if (triIndexCount > 0 && triangleCount === 0) error('triangle-index list references an empty triangle buffer');

  for (let i = 0; i < triangleCount; i++) {
    const triangle = doc.triangles[i];
    if (triangle.v0 >= vertexCount || triangle.v1 >= vertexCount || triangle.v2 >= vertexCount) error(`triangle ${i} references a vertex outside 0..${vertexCount - 1}`);
    if (triangle.zoneIndex >= zoneCount) error(`triangle ${i} references zone ${triangle.zoneIndex}, but there are ${zoneCount}`);
    if (triangle.collAttrIndex >= collAttrDescCount) error(`triangle ${i} references collision attribute ${triangle.collAttrIndex}, but there are ${collAttrDescCount}`);
  }

  for (let i = 0; i < remapRowCount; i++) if (doc.remap[i] >= surfaceTagCount) error(`remap row ${i} references surface tag ${doc.remap[i]}, but there are ${surfaceTagCount}`);
  let row = 0;
  for (let i = 0; i < zoneCount; i++) {
    const zone = doc.zones[i];
    if (zone.firstRow !== row) error(`zone ${i} starts at row ${zone.firstRow}, expected ${row}`);
    if (zone.rowCount === 0) warning(`zone ${i} has no rows`);

    // we only scan rows that chain correctly, since anything else has already produced an error so it'd just be superfluous junk
    if (zone.firstRow === row && row + zone.rowCount <= remapRowCount) {
      const zoneTags = new Set<number>();
      for (let r = zone.firstRow; r < zone.firstRow + zone.rowCount; r++) {
        const entry = doc.surfaceTags[doc.remap[r]];
        if (entry === undefined) break;
        if (zoneTags.has(entry.tag)) {
          warning(`zone ${i} lists tag ${surfaceTagLabel(entry.tag)} twice`);
          break;
        }
        zoneTags.add(entry.tag);
      }
    }
    row += zone.rowCount;
  }
  if (row !== remapRowCount) error(`zones cover ${row} remap rows, but the remap array has ${remapRowCount}`);

  let maxCellEnd = 0;
  let listed = 0;
  let nonSentinelCells = 0;
  const triGroup = new Map<number, number>();
  const groupConflicts = new Set<number>();
  const ranges: Array<{ start: number; end: number }> = [];

  for (let i = 0; i < cellCount; i++) {
    const cell = doc.cells[i];
    if (cell.listCount === 0) {
      if (cell.runSlotIndex !== 0xFFFF) error(`sentinel cell ${i} has run slot ${cell.runSlotIndex}, expected 0xFFFF`);
      continue;
    }
    nonSentinelCells++;

    const slotOk = cell.runSlotIndex < runSlotCount;
    if (!slotOk) error(`cell ${i} references run slot ${cell.runSlotIndex}, but there are ${runSlotCount}`);
    const listOk = cell.listStart + cell.listCount <= triIndexCount;
    if (!listOk) error(`cell ${i} covers triangle indices ${cell.listStart}..${cell.listStart + cell.listCount - 1}, but the list has ${triIndexCount}`);

    if (slotOk) {
      const slot = doc.runSlots[cell.runSlotIndex];
      for (const span of [...slot.floorRuns, ...slot.wallRuns]) {
        if (span.start === 0xFFFF || span.end === 0xFFFF) continue;
        if (span.end >= cell.listCount) error(`cell ${i} has a run spanning ${span.start}..${span.end}, but its list holds ${cell.listCount} entries`);
      }

      if (listOk) {
        const spans = [slot.floorRuns[0], slot.floorRuns[1], slot.wallRuns[0], slot.wallRuns[1]];
        for (let gi = 0; gi < 4; gi++) {
          const span = spans[gi];
          if (span.start === 0xFFFF || span.end === 0xFFFF) continue;
          for (let k = span.start; k <= span.end; k++) {
            const tri = doc.triIndices[cell.listStart + k];
            const known = triGroup.get(tri);
            if (known === undefined) triGroup.set(tri, gi);
            else if (known !== gi) groupConflicts.add(tri);
          }
        }
      }
    }

    maxCellEnd = Math.max(maxCellEnd, cell.listStart + cell.listCount);
    listed += cell.listCount;
    ranges.push({ start: cell.listStart, end: cell.listStart + cell.listCount });
  }

  if (maxCellEnd !== triIndexCount) warning(`cell lists end at ${maxCellEnd}, but triIndexCount is ${triIndexCount}`);
  if (listed !== triIndexCount) warning(`cell list counts sum to ${listed}, but triIndexCount is ${triIndexCount}`);
  if (runSlotCount !== nonSentinelCells) warning(`run slot count is ${runSlotCount}, but ${nonSentinelCells} cells are non-sentinel`);
  if (groupConflicts.size > 0) warning(`${groupConflicts.size} triangles appear in more than one run group`);

  ranges.sort((a, b) => a.start - b.start);
  for (let i = 1; i < ranges.length; i++)
    if (ranges[i].start < ranges[i - 1].end) {
      error(`cell triangle-index ranges overlap at index ${ranges[i].start}`);
      break;
    };

  for (let i = 0; i < runSlotCount; i++) {
    const slot = doc.runSlots[i];
    for (const span of [...slot.floorRuns, ...slot.wallRuns]) {
      if (span.start === 0xFFFF && span.end === 0xFFFF) continue;
      if (span.start === 0xFFFF || span.end === 0xFFFF) error(`run slot ${i} has a half-empty span ${span.start}..${span.end}`);
      else if (span.start > span.end) error(`run slot ${i} has a reversed span ${span.start}..${span.end}`);
    }
  }

  for (let i = 0; i < triIndexCount; i++) if (doc.triIndices[i] >= triangleCount) error(`triangle index ${i} is ${doc.triIndices[i]}, but there are ${triangleCount} triangles`);

  if (doc.segmentData) {
    const segmentCount = doc.segmentData.segments.length;
    let attrRefCount = 0;
    for (let i = 0; i < segmentCount; i++) {
      const segment = doc.segmentData.segments[i];
      attrRefCount += segment.collAttrIndices.length;
      for (const index of segment.collAttrIndices) if (index >= collAttrDescCount) error(`segment ${i} references collision attribute ${index}, but there are ${collAttrDescCount}`);
    }

    const expectedPad = attrRefCount & 1 ? 2 : 0;
    if (doc.segmentData.pad.length !== expectedPad) error(`segment padding is ${doc.segmentData.pad.length} bytes, expected ${expectedPad}`);
    const expectedTail = segmentCount & 1 ? 2 : 0;
    if (doc.segmentData.tailPad.length !== expectedTail) error(`segment tail padding is ${doc.segmentData.tailPad.length} bytes, expected ${expectedTail}`);
    if (segmentCount > 0xFFFF) error(`segment count ${segmentCount} exceeds the u16 limit`);
    if (attrRefCount > 0xFFFF) error(`segment attribute reference count ${attrRefCount} exceeds the u16 limit`);
  }

  if (options.acceleration) issues.push(...validateAccelerationXCL(doc, { game: options.game }));

  if (omitted > 0) issues.push({ severity: XCLIssueSeverity.Warning, message: `${omitted} additional issues omitted` });
  return issues;
};

export const convertXCL = (doc: XCLDocument, version: XCLVersion, options: XCLConvertOptions = {}): XCLDocument => {
  if (doc.empty) return doc;

  if (version === XCLVersion.V1 && doc.segmentData && !options.dropSegments) throw new UnsupportedDataError('V2 file has segment data; pass --drop-segments to discard it');
  if (doc.version === version && options.game === undefined) return doc;

  const game = options.game ?? (version === XCLVersion.V2 ? 'yw3' : detectXCLGame(doc).game ?? 'yw3');
  if (version === XCLVersion.V2 && game === 'ywb' && !options.allowUnsupportedGameVersion) throw new UnsupportedDataError('YWB has no V2 XCL files; pass allowUnsupportedGameVersion to write one anyway');

  if (doc.version === version) {
    const detection = detectXCLGame(doc);
    if (detection.game === game || detection.matches.includes(game)) return doc;
  }

  const converted: XCLDocument = { ...doc, version, ...(version === XCLVersion.V1 ? { segmentData: undefined } : {}) };
  if (converted.triangles.length === 0) return { ...converted, cellSize: computeXCLCellSize(version, converted.aabb, converted.cellCols, converted.cellRows) };

  return rebuildAccelerationXCL(converted, { game, attrGroup: options.attrGroup });
};

export type XCLJSONFloat = number | '-0';
export interface XCLJSONVertex {
  x: XCLJSONFloat;
  y: XCLJSONFloat;
  z: XCLJSONFloat;
}

export interface XCLJSONAABB {
  minX: XCLJSONFloat;
  minZ: XCLJSONFloat;
  maxX: XCLJSONFloat;
  maxZ: XCLJSONFloat;
}

export interface XCLJSONCellSize {
  x: XCLJSONFloat;
  z: XCLJSONFloat;
}

export interface XCLJSONSegmentData {
  segments: XCLSegment[];
  pad: string;
  tailPad: string;
}

export interface XCLJSONSurfaceTag {
  tag: number;
  value: number;
  name?: XCLSurfaceTagName; // if the name is known so all but 0xC7CB7332
}

export interface XCLJSON {
  format: 'xcl';
  jsonVersion: number;
  version: 'V1' | 'V2';
  empty: boolean;
  cellCols: number;
  cellRows: number;
  aabb: XCLJSONAABB;
  cellSize: XCLJSONCellSize;
  vertices: XCLJSONVertex[];
  triangles: XCLTriangle[];
  surfaceTags: XCLJSONSurfaceTag[];
  remap: number[];
  zones: XCLZone[];
  collAttrs: XCLCollAttrDesc[];
  runSlots: XCLRunSlot[];
  cells: XCLCell[];
  triIndices: number[];
  segments?: XCLJSONSegmentData;
}

const bytesToHex = (bytes: Uint8Array): string => {
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
};

const hexToBytes = (value: unknown, what: string): Uint8Array => {
  if (typeof value !== 'string') throw new ValidityError(`${what} must be a hex string`);
  if (value.length & 1) throw new ValidityError(`${what} must have an even number of hex digits`);

  const out = new Uint8Array(value.length / 2);
  for (let i = 0; i < out.length; i++) {
    const byte = +('0x' + value.slice(i * 0x02, i * 0x02 + 0x02));
    if (Number.isNaN(byte)) throw new ValidityError(`${what} contains a non-hex character`);
    out[i] = byte;
  }
  return out;
};

const toJSONFloat = (value: number): XCLJSONFloat => (Object.is(value, -0) ? '-0' : value);
export const toXCLJSON = (doc: XCLDocument): XCLJSON => {
  const json: XCLJSON = {
    format: 'xcl',
    jsonVersion: XCL_JSON_VERSION,
    version: xclVersionNames[doc.version],
    empty: doc.empty,
    cellCols: doc.cellCols,
    cellRows: doc.cellRows,
    aabb: {
      minX: toJSONFloat(doc.aabb.minX),
      minZ: toJSONFloat(doc.aabb.minZ),
      maxX: toJSONFloat(doc.aabb.maxX),
      maxZ: toJSONFloat(doc.aabb.maxZ),
    },
    cellSize: {
      x: toJSONFloat(doc.cellSize.x),
      z: toJSONFloat(doc.cellSize.z),
    },
    vertices: doc.vertices.map(vertex => ({
      x: toJSONFloat(vertex.x),
      y: toJSONFloat(vertex.y),
      z: toJSONFloat(vertex.z),
    })),
    triangles: doc.triangles.map(triangle => ({ ...triangle })),
    surfaceTags: doc.surfaceTags.map(({ tag, value }) => {
      const name = surfaceTagName(tag);
      return name === undefined ? { tag, value } : { tag, value, name };
    }),
    remap: [...doc.remap],
    zones: doc.zones.map(zone => ({ ...zone })),
    collAttrs: doc.collAttrs.map(attr => ({ ...attr })),
    runSlots: doc.runSlots.map(slot => ({
      floorRuns: [{ ...slot.floorRuns[0] }, { ...slot.floorRuns[1] }],
      wallRuns: [{ ...slot.wallRuns[0] }, { ...slot.wallRuns[1] }],
    })),
    cells: doc.cells.map(cell => ({ ...cell })),
    triIndices: [...doc.triIndices],
  };

  if (doc.segmentData) {
    json.segments = {
      segments: doc.segmentData.segments.map(segment => ({
        nameHash: segment.nameHash,
        collAttrIndices: [...segment.collAttrIndices],
      })),
      pad: bytesToHex(doc.segmentData.pad),
      tailPad: bytesToHex(doc.segmentData.tailPad),
    };
  }

  return json;
};

const asObject = (value: unknown, what: string): Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new ValidityError(`${what} must be an object`);
  return value as Record<string, unknown>;
};

const asArray = (value: unknown, what: string): unknown[] => {
  if (!Array.isArray(value)) throw new ValidityError(`${what} must be an array`);
  return value;
};

const asBoolean = (value: unknown, what: string): boolean => {
  if (typeof value !== 'boolean') throw new ValidityError(`${what} must be a boolean`);
  return value;
};

const asNumber = (value: unknown, what: string): number => {
  if (value === '-0') return -0;
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new ValidityError(`${what} must be a finite number or "-0"`);
  return value;
};

const asInt = (value: unknown, min: number, max: number, what: string): number => {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) throw new ValidityError(`${what} must be an integer in ${min}..${max}`);
  return value;
};

const asU16 = (value: unknown, what: string): number => asInt(value, 0, 0xFFFF, what);
const asU32 = (value: unknown, what: string): number => asInt(value, 0, 0xFFFFFFFF, what);
const asVertex = (value: unknown, what: string): XCLVertex => {
  const object = asObject(value, what);
  return {
    x: asNumber(object.x, `${what}.x`),
    y: asNumber(object.y, `${what}.y`),
    z: asNumber(object.z, `${what}.z`),
  };
};

const asTriangle = (value: unknown, what: string): XCLTriangle => {
  const object = asObject(value, what);
  return {
    v0: asU16(object.v0, `${what}.v0`),
    v1: asU16(object.v1, `${what}.v1`),
    v2: asU16(object.v2, `${what}.v2`),
    zoneIndex: asU16(object.zoneIndex, `${what}.zoneIndex`),
    collAttrIndex: asU16(object.collAttrIndex, `${what}.collAttrIndex`),
    pad: asU16(object.pad, `${what}.pad`),
  };
};

const asSpan = (value: unknown, what: string): XCLSpan => {
  const object = asObject(value, what);
  return {
    start: asU16(object.start, `${what}.start`),
    end: asU16(object.end, `${what}.end`),
  };
};

const asSurfaceTagName = (value: unknown, what: string): XCLSurfaceTagName => {
  if (typeof value !== 'string' || surfaceTagHash(value) === undefined) throw new ValidityError(`${what} must be a known surface tag name`);
  return value as XCLSurfaceTagName;
};

const asSurfaceTagHash = (value: unknown, what: string): number => {
  if (typeof value === 'number') return asU32(value, what);
  if (typeof value !== 'string') throw new ValidityError(`${what} must be a u32, a known surface tag name, or a 0x-prefixed hex string`);

  const hash = surfaceTagHash(value);
  if (hash !== undefined) return hash;
  if (/^0[xX][0-9A-Fa-f]{1,8}$/.test(value)) return +value;
  throw new ValidityError(`${what} must be a known surface tag name or a 0x-prefixed u32`);
};

const asSurfaceTag = (value: unknown, what: string): XCLSurfaceTag => {
  const object = asObject(value, what);
  const name = object.name === undefined ? undefined : asSurfaceTagName(object.name, `${what}.name`);

  let tag: number;
  if (object.tag === undefined) {
    if (name === undefined) throw new ValidityError(`${what} must have a tag or name`);
    tag = surfaceTagHashes[name];
  } else {
    tag = asSurfaceTagHash(object.tag, `${what}.tag`);
    if (name !== undefined && surfaceTagHashes[name] !== tag) throw new ValidityError(`${what}.name ${name} does not match ${what}.tag ${toHexU32(tag)}`);
  }

  return { tag, value: asU32(object.value, `${what}.value`) };
};

export const fromXCLJSON = (value: unknown): XCLDocument => {
  const root = asObject(value, 'XCL JSON');
  if (root.format !== 'xcl') throw new ValidityError('XCL JSON must have format "xcl"');
  if (root.jsonVersion !== XCL_JSON_VERSION) throw new ValidityError(`unsupported XCL JSON version ${String(root.jsonVersion)}`);
  if (root.version !== 'V1' && root.version !== 'V2') throw new ValidityError('XCL JSON version must be "V1" or "V2"');

  if (asBoolean(root.empty, 'empty')) {
    if (root.version !== 'V1') throw new ValidityError('an empty XCL must use version "V1"');
    for (const key of ['vertices', 'triangles', 'surfaceTags', 'remap', 'zones', 'collAttrs', 'runSlots', 'cells', 'triIndices']) if (root[key] !== undefined && asArray(root[key], key).length !== 0) throw new ValidityError(`an empty XCL must have an empty ${key} array`);
    if (root.segments !== undefined) throw new ValidityError('an empty XCL must not have segment data');
    if (root.cellCols !== undefined && asU16(root.cellCols, 'cellCols') !== 0) throw new ValidityError('an empty XCL must have cellCols 0');
    if (root.cellRows !== undefined && asU32(root.cellRows, 'cellRows') !== 0) throw new ValidityError('an empty XCL must have cellRows 0');
    if (root.aabb !== undefined) {
      const aabb = asObject(root.aabb, 'aabb');
      for (const key of ['minX', 'minZ', 'maxX', 'maxZ']) if (asNumber(aabb[key], `aabb.${key}`) !== 0) throw new ValidityError(`an empty XCL must have aabb.${key} 0`);
    }
    if (root.cellSize !== undefined) {
      const cellSize = asObject(root.cellSize, 'cellSize');
      for (const key of ['x', 'z']) if (asNumber(cellSize[key], `cellSize.${key}`) !== 0) throw new ValidityError(`an empty XCL must have cellSize.${key} 0`);
    }
    return createEmpty();
  }

  const version = root.version === 'V1' ? XCLVersion.V1 : XCLVersion.V2;
  const aabbObject = asObject(root.aabb, 'aabb');
  const cellSizeObject = asObject(root.cellSize, 'cellSize');
  const doc: XCLDocument = {
    version,
    empty: false,
    cellCols: asU16(root.cellCols, 'cellCols'),
    cellRows: asU32(root.cellRows, 'cellRows'),
    aabb: {
      minX: asNumber(aabbObject.minX, 'aabb.minX'),
      minZ: asNumber(aabbObject.minZ, 'aabb.minZ'),
      maxX: asNumber(aabbObject.maxX, 'aabb.maxX'),
      maxZ: asNumber(aabbObject.maxZ, 'aabb.maxZ'),
    },
    cellSize: {
      x: asNumber(cellSizeObject.x, 'cellSize.x'),
      z: asNumber(cellSizeObject.z, 'cellSize.z'),
    },
    vertices: asArray(root.vertices, 'vertices').map((item, i) => asVertex(item, `vertices[${i}]`)),
    triangles: asArray(root.triangles, 'triangles').map((item, i) => asTriangle(item, `triangles[${i}]`)),
    surfaceTags: asArray(root.surfaceTags, 'surfaceTags').map((item, i) => asSurfaceTag(item, `surfaceTags[${i}]`)),
    remap: asArray(root.remap, 'remap').map((item, i) => asU16(item, `remap[${i}]`)),
    zones: asArray(root.zones, 'zones').map((item, i) => {
      const object = asObject(item, `zones[${i}]`);
      return {
        firstRow: asU16(object.firstRow, `zones[${i}].firstRow`),
        rowCount: asU16(object.rowCount, `zones[${i}].rowCount`),
      };
    }),
    collAttrs: asArray(root.collAttrs, 'collAttrs').map((item, i) => {
      const object = asObject(item, `collAttrs[${i}]`);
      return {
        nameHash: asU32(object.nameHash, `collAttrs[${i}].nameHash`),
        groupHash: asU32(object.groupHash, `collAttrs[${i}].groupHash`),
        meshClass: asU32(object.meshClass, `collAttrs[${i}].meshClass`),
      };
    }),
    runSlots: asArray(root.runSlots, 'runSlots').map((item, i) => {
      const object = asObject(item, `runSlots[${i}]`);
      const floorRuns = asArray(object.floorRuns, `runSlots[${i}].floorRuns`);
      const wallRuns = asArray(object.wallRuns, `runSlots[${i}].wallRuns`);
      if (floorRuns.length !== 2) throw new ValidityError(`runSlots[${i}].floorRuns must have 2 spans`);
      if (wallRuns.length !== 2) throw new ValidityError(`runSlots[${i}].wallRuns must have 2 spans`);
      return {
        floorRuns: [
          asSpan(floorRuns[0], `runSlots[${i}].floorRuns[0]`),
          asSpan(floorRuns[1], `runSlots[${i}].floorRuns[1]`),
        ],
        wallRuns: [
          asSpan(wallRuns[0], `runSlots[${i}].wallRuns[0]`),
          asSpan(wallRuns[1], `runSlots[${i}].wallRuns[1]`),
        ],
      };
    }),
    cells: asArray(root.cells, 'cells').map((item, i) => {
      const object = asObject(item, `cells[${i}]`);
      return {
        listStart: asU16(object.listStart, `cells[${i}].listStart`),
        listCount: asU16(object.listCount, `cells[${i}].listCount`),
        runSlotIndex: asU16(object.runSlotIndex, `cells[${i}].runSlotIndex`),
        pad: asU16(object.pad, `cells[${i}].pad`),
      };
    }),
    triIndices: asArray(root.triIndices, 'triIndices').map((item, i) => asU16(item, `triIndices[${i}]`)),
  };

  if (root.segments !== undefined) {
    const segmentsObject = asObject(root.segments, 'segments');
    const segments = asArray(segmentsObject.segments, 'segments.segments').map((item, i) => {
      const object = asObject(item, `segments.segments[${i}]`);
      return {
        nameHash: asU32(object.nameHash, `segments.segments[${i}].nameHash`),
        collAttrIndices: asArray(object.collAttrIndices, `segments.segments[${i}].collAttrIndices`).map((index, j) => asU16(index, `segments.segments[${i}].collAttrIndices[${j}]`)),
      };
    });
    doc.segmentData = {
      segments,
      pad: hexToBytes(segmentsObject.pad ?? '', 'segments.pad'),
      tailPad: hexToBytes(segmentsObject.tailPad ?? '', 'segments.tailPad'),
    };
  }

  const errors = validateXCL(doc).filter(issue => issue.severity === XCLIssueSeverity.Error);
  if (errors.length > 0) {
    const messages = errors.slice(0, 5).map(issue => issue.message).join('; ');
    throw new ValidityError(`invalid XCL JSON: ${messages}${errors.length > 5 ? '; ...' : ''}`);
  }

  return doc;
};
