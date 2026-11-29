export {
  CompressionMethod,
  L5CC_HEADER_SIZE,
  compressL5CC,
  compressionMethodNames,
  decompressL5CC,
  readL5CCHeader,
} from './algorithms/compression/l5cc.ts';
export type { L5CCFile, L5CCHeader } from './algorithms/compression/l5cc.ts';

export { compressHuffman4, compressHuffman8, decompressHuffman4, decompressHuffman8 } from './algorithms/compression/huffman.ts';
export { compressLZ10, decompressLZ10 } from './algorithms/compression/lz10.ts';
export { compressRLE, decompressRLE } from './algorithms/compression/rle.ts';

export { crc32, crc32Combine, crc32String } from './algorithms/crc32.js';

export {
  compactZonesXCL,
  computeXCLCellSize,
  detectXCLGame,
  rebuildAccelerationXCL,
  validateAccelerationXCL,
  xclGameNames,
  xclGames,
  xclRunGroupNames,
} from './acceleration.ts';
export type {
  XCLAccelerationValidateOptions,
  XCLGame,
  XCLGameDetection,
  XCLRebuildOptions,
  XCLRunGroup,
  XCLValidateOptions,
} from './acceleration.ts';

export { renderXCL, xclColorModes } from './render.ts';
export type { XCLColorMode, XCLRenderCell, XCLRenderOptions } from './render.ts';

export { segmentAreaCodes, segmentLabel, segmentName, segmentNames } from './segment-names.ts';

export {
  surfaceTagHash,
  surfaceTagHashes,
  surfaceTagLabel,
  surfaceTagName,
  surfaceTagNames,
} from './surface-tags.ts';
export type { XCLSurfaceTagName } from './surface-tags.ts';

export {
  V1_HEADER_SIZE,
  V2_CHUNK_ENTRY_SIZE,
  V2_HEADER_SIZE,
  XCLChunkType,
  XCLIssueSeverity,
  XCLVersion,
  XCL_EMPTY_SIZE,
  XCL_JSON_VERSION,
  convertXCL,
  fromXCLJSON,
  readXCL,
  readXCLInfo,
  toXCLJSON,
  validateXCL,
  writeXCL,
  xclChunkTypeNames,
  xclInfo,
  xclVersionNames,
} from './xcl.ts';
export type {
  XCLAABB,
  XCLCell,
  XCLCellSize,
  XCLChunk,
  XCLCollAttrDesc,
  XCLConvertOptions,
  XCLDocument,
  XCLInfo,
  XCLIssue,
  XCLJSON,
  XCLJSONAABB,
  XCLJSONCellSize,
  XCLJSONFloat,
  XCLJSONSegmentData,
  XCLJSONSurfaceTag,
  XCLJSONVertex,
  XCLRunSlot,
  XCLSegment,
  XCLSegmentData,
  XCLSpan,
  XCLSurfaceTag,
  XCLTriangle,
  XCLVertex,
  XCLZone,
} from './xcl.ts';
