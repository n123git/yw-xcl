#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { compactZonesXCL, detectXCLGame, rebuildAccelerationXCL, resolveXCLGame, xclGameNames, type XCLGame, type XCLGameDetection, type XCLGameOption } from './acceleration.ts';
import {
  CompressionMethod,
  compressL5CC,
  compressionMethodNames,
  decompressL5CC,
  type L5CCFile,
} from './algorithms/compression/l5cc.ts';
import { CustomError, UnsupportedDataError, ValidityError } from './error.js';
import { renderXCL, xclColorModes, type XCLColorMode, type XCLRenderCell } from './render.ts';
import { surfaceTagLabel, surfaceTagName, type XCLSurfaceTagName } from './surface-tags.ts';
import {
  XCLIssueSeverity,
  XCLVersion,
  convertXCL,
  fromXCLJSON,
  readXCL,
  toXCLJSON,
  validateXCL,
  writeXCL,
  xclChunkTypeNames,
  xclInfo,
  xclVersionNames,
  type XCLDocument,
  type XCLInfo,
  type XCLIssue,
} from './xcl.ts';

const TOOL_VERSION: "1.1.0" = "1.1.0"; // hardcoded because i dont want to bother with inlining in the .exe build and i may never need to update this tool (maybe 1-3 patches)

/*
 * yup im using TS for once
 * (to be fair it IS after GTA6 :p)
 */
enum ExitCode {
  Ok = 0,
  Validation = 1,
  Usage = 2,
  Unsupported = 3,
  IO = 4,
}

class UsageError extends CustomError {}
type GameOption = XCLGameOption;
interface Options {
  json: boolean;
  stats: boolean;
  quiet: boolean;
  verbose: boolean;
  force: boolean;
  raw: boolean;
  strict: boolean;
  compact: boolean;
  dropSegments: boolean;
  keepAabb: boolean;
  keepCellSize: boolean;
  compactZones: boolean;
  noAccel: boolean;
  allowYwbV2: boolean;
  colorBy: string;
  segments: boolean;
  grid: boolean;
  doubleSided: boolean;
  cell?: string;
  game: GameOption;
  output?: string;
  method: string;
  to?: string;
  help: boolean;
  version: boolean;
}

interface LoadedXCL {
  data: Uint8Array;
  sourceSize: number;
  container?: L5CCFile;
  doc: XCLDocument;
  warnings: XCLIssue[];
}

interface InfoResult {
  file: string;
  ok: boolean;
  container?: {
    method: string;
    compressedSize: number;
    decompressedSize: number;
    ratio?: number;
  };
  version?: string;
  empty?: boolean;
  game?: string;
  gameMatches?: string[];
  chunks?: Array<{ type: number; name: string; offset: number; size: number }>;
  tags?: Array<{ tag: number; name?: XCLSurfaceTagName; count: number }>;
  counts?: {
    vertices: number;
    triangles: number;
    surfaceTags: number;
    remapRows: number;
    zones: number;
    collAttrs: number;
    runSlots: number;
    cells: number;
    triIndices: number;
    segments: number;
  };
  error?: string;
  warnings?: XCLIssue[];
}

interface ValidateResult {
  file: string;
  ok: boolean;
  issues: XCLIssue[];
}

const usage = `Usage: yw-xcl <command> [options]

Commands:
  info <file...>          Show container and XCL metadata
  validate <file...>      Validate XCL (structure, references, acceleration etc)
  decompress <file>       Decompress an L5CC container to a raw blob (.xcl is wrapped in a L5CC container)
  compress <file>         Compress a decompressed XCL
  export <file>           Convert XCL to JSON
  import <file>           Create an XCL file from JSON
  convert <file>          Convert between versions and games
  rebuild <file>          Rebuild the cell grid, run slots, and tri-index list
  render <file>           Visualise the .xcl as a .glb (by default uses <NAME>.glb if -o is unused)

Options:
  -j, --json              Output JSON (info, validate)
  -s, --stats             Include size statistics (info)
  -q, --quiet             Only report errors
  -v, --verbose           Adds extra detail
  -f, --force             Overwrite output files
  -o, --output <path>     Output path (use - for stdout)
  -g, --game <name>       Writer: auto (default), yw3, or ywb
      --raw               Treat input/output as decompressed XCL, so no L5CC container
      --method <name>     Output compression: auto (default), none, lz10, huffman4, huffman8, rle, zlib
      --to <v1|v2>        Target version for conversion (defaults to v1 with -g ywb)
      --drop-segments     Discard segment data when converting to V1 (recommended!)
      --allow-ywb-v2      Allow creation of a V2 YWB file; this should never exist in practice.
      --no-accel          Skip acceleration validation
      --keep-aabb         Keep the stored AABB instead of recomputing it
      --keep-cell-size    Keep the stored cell sizes instead of recomputing them
      --compact-zones     Drop unused zones, remap rows, and surface tags
      --strict            Treat validation warnings as errors
      --compact           Write compact JSON on export
      --color-by <mode>   Surface coloring for render: zone (default), attr, or rungroup
      --segments          Render one node per map segment (needs segment data)
      --grid              Outline the acceleration grid cells in render output
      --cell <x,z>        Render only the triangles listed in one grid cell (and outline it)
      --double-sided      Make render materials double-sided (otherwise back faces are culled)
  -h, --help              Show this help (yay!)
  -V, --ver, --version    Show the version

Examples: 
  yw-xcl convert samples/yw3/t101g00.xcl --game ywb --to v1 --drop-segments # convert a YW3 XCL to YWB format 
  yw-xcl convert samples/ywb/t106g00.xcl --game yw3 --to v2 # convert a YWB XCL to YW3 (you may wish to add segment data since YWB XCL files don't have it, but YW3 XCL files for segmented maps do) 
  yw-xcl export samples/yw3/t101g00.xcl -o - # export JSON to stdout
  yw-xcl import wow.json -o wow.xcl # create an XCL file from JSON 
  yw-xcl info samples/yw3/t101g00.xcl samples/yw3/t101i01.xcl -js # display info about 2 XCL files at once 
  yw-xcl info samples/yw3/t101g00.xcl -js # display as JSON with compression ratio information
  yw-xcl validate samples/yw3/t101g00.xcl --no-accel # validate an XCL file but skip acceleration validation 
  yw-xcl validate samples/yw3/t101g00.xcl --strict # treat validation warnings as errors 
  yw-xcl validate samples/yw3/t101g00.xcl -vj # validate and output verbose JSON 
  yw-xcl rebuild samples/ywb/t106g00.xcl --force # rebuild and overwrite the existing output file (t106g00.rebuilt.xcl)
  yw-xcl rebuild samples/ywb/t106g00.xcl --compact-zones # remove unused zones, remap rows and surface tags
  yw-xcl render samples/yw3/t101g00.xcl --color-by rungroup --grid --double-sided # floor/wall coloring with the grid overlay 
  yw-xcl render samples/yw3/t101g00.xcl --cell 12,7 # only the triangles in one grid cell 
  yw-xcl decompress samples/yw3/t101g00.xcl -o - # decompress the XCL and write the raw data to stdout (probably don't do this in a terminal!) 
  yw-xcl compress samples/yw3/t101g00.raw --method lz10 # compress a raw XCL using LZ10`;

const describeError = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const isErrno = (error: unknown, code: string): error is NodeJS.ErrnoException => error instanceof Error && 'code' in error && error.code === code;
const errorExitCode = (error: unknown): ExitCode => {
  if (error instanceof UsageError) return ExitCode.Usage;
  if (error instanceof UnsupportedDataError) return ExitCode.Unsupported;
  if (isErrno(error, 'ENOENT') || isErrno(error, 'EACCES') || isErrno(error, 'EEXIST')) return ExitCode.IO;
  return ExitCode.Validation;
};

const chunkName = (type: number): string => xclChunkTypeNames[type as keyof typeof xclChunkTypeNames] ?? `type ${type}`;

interface SurfaceTagCount {
  tag: number;
  name?: XCLSurfaceTagName;
  count: number;
}

const surfaceTagCounts = (doc: XCLDocument): SurfaceTagCount[] => {
  const counts = new Map<number, number>();
  for (const { tag } of doc.surfaceTags) counts.set(tag, (counts.get(tag) ?? 0) + 1);

  return [...counts].map(([tag, count]) => {
    const name = surfaceTagName(tag);
    return { tag, count, ...(name === undefined ? {} : { name }) };
  }).sort((a, b) => b.count - a.count || a.tag - b.tag);
};

const loadXCL = async (file: string, options: Options): Promise<LoadedXCL> => {
  const buf = await readFile(file);
  let data: Uint8Array = buf;
  let container: L5CCFile | undefined;

  if (!options.raw) {
    const l5cc = decompressL5CC(buf);
    data = l5cc.data;
    container = l5cc;
  }

  const warnings: XCLIssue[] = [];
  const doc = readXCL(data, warnings);
  return { data, sourceSize: buf.length, ...(container ? { container } : {}), doc, warnings };
};

const reportWarnings = (file: string, warnings: XCLIssue[], options: Options): void => {
  if (options.quiet) return;
  for (const warning of warnings) console.error(`${file}: warning: ${warning.message}`);
};

const writeOutput = async (output: string, data: Uint8Array | string, options: Options): Promise<ExitCode> => {
  if (output === '-') {
    process.stdout.write(data);
    return ExitCode.Ok;
  }

  try {
    if (options.force) await writeFile(output, data);
    else await writeFile(output, data, { flag: 'wx' });
  } catch (error) {
    if (!options.force && isErrno(error, 'EEXIST')) {
      console.error(`${output} already exists; use -f to overwrite`);
      return ExitCode.IO;
    }
    throw error;
  }

  if (!options.quiet) {
    const size = typeof data === 'string' ? Buffer.byteLength(data) : data.length;
    console.error(`wrote ${output} (${size} bytes)`);
  }
  return ExitCode.Ok;
};

// if undefined let compressL5CC choose
const parseMethod = (name: string): CompressionMethod | undefined => {
  switch (name.toLowerCase()) {
    case 'auto':
      return undefined;
    case 'none':
      return CompressionMethod.None;
    case 'lz10':
      return CompressionMethod.LZ10;
    case 'huffman4':
      return CompressionMethod.Huffman4;
    case 'huffman8':
      return CompressionMethod.Huffman8;
    case 'rle':
      return CompressionMethod.RLE;
    case 'zlib':
      return CompressionMethod.ZLib;
    default:
      throw new UsageError(`unknown compression method "${name}"; use auto, none, lz10, huffman4, huffman8, rle, or zlib`);
  }
};

const encodeOutput = (raw: Uint8Array, options: Options): Uint8Array => options.raw ? raw : compressL5CC(raw, parseMethod(options.method));

const parseVersion = (value: string | undefined): XCLVersion | undefined => {
  if (value === undefined) return undefined;
  const normalized = value.toLowerCase().replace(/^v/, '');
  if (normalized === '1') return XCLVersion.V1;
  if (normalized === '2') return XCLVersion.V2;
  throw new UsageError(`unknown version "${value}"; use v1 or v2`);
};

const parseGame = (value: string | undefined): GameOption | null => {
  if (value === undefined) return 'auto';
  const normalized = value.toLowerCase();
  if (normalized === 'auto') return 'auto';
  if (normalized === 'yw3' || normalized === '3') return 'yw3';
  if (normalized === 'ywb' || normalized === 'b') return 'ywb';
  return null;
};

const describeGame = (detection: XCLGameDetection): string => {
  if (detection.matches.length > 1) return 'YW3/YWB (ambiguous)';
  if (detection.game !== null) return xclGameNames[detection.game];
  return 'unknown';
};

const resolveGame = (doc: XCLDocument, option: GameOption, options: Options): XCLGame =>
  resolveXCLGame(doc, option, detection => {
    if (options.quiet) return;
    const reason = detection.problem ?? (detection.matches.length === 0 ? 'acceleration data matches neither writer' : `${detection.matches.length} writers match`);
    console.error(`cannot determine the XCL writer (${reason}); using YW3`);
  });

type OutputCommand = 'decompress' | 'export' | 'import' | 'convert' | 'rebuild' | 'compress' | 'render';
const outputBase = (input: string): string => {
  for (const suffix of ['.raw.xcl', '.raw.json', '.xcl', '.json']) {
    if (input.toLowerCase().endsWith(suffix)) return input.slice(0, -suffix.length);
  }
  return input;
};

const defaultOutput = (command: OutputCommand, input: string, options: Options, version?: string): string => {
  const base = outputBase(input);
  const container = options.raw ? '.raw.xcl' : '.xcl';

  switch (command) {
    case 'decompress':
      return `${base}.raw.xcl`;
    case 'export':
      return `${base}.json`;
    case 'import':
      return `${base}${container}`;
    case 'convert':
      return `${base}.${version ?? ''}${container}`;
    case 'rebuild':
      return `${base}.rebuilt${container}`;
    case 'compress':
      return `${base}.packed.xcl`;
    case 'render':
      return `${base}.glb`;
  }
};

const parseColorBy = (value: string): XCLColorMode => {
  const normalized = value.toLowerCase();
  const mode = xclColorModes.find(candidate => candidate === normalized);
  if (mode === undefined) throw new UsageError(`unknown color mode "${value}"; use ${xclColorModes.join(', ')}`);
  return mode;
};

const parseCell = (value: string | undefined): XCLRenderCell | undefined => {
  if (value === undefined) return undefined;
  const match = /^(\d+),(\d+)$/.exec(value);
  if (!match) throw new UsageError(`invalid cell "${value}"; use --cell <x,z> with the tile column and row, e.g. 12,7`);
  return { x: Number(match[1]), z: Number(match[2]) };
};

const printInfo = (file: string, loaded: LoadedXCL, info: XCLInfo, options: Options): void => {
  console.log(file);

  if (loaded.container) {
    const method = compressionMethodNames[loaded.container.header.method];
    console.log(`  container: ${method}, ${loaded.sourceSize} -> ${loaded.data.length} bytes`);
    if (options.stats) console.log(`  ratio: ${((loaded.sourceSize / loaded.data.length) * 100).toFixed(1)}%`);
  } else console.log(`  container: raw, ${loaded.data.length} bytes`);

  console.log(`  version: ${xclVersionNames[info.version]}${info.empty ? ' (empty)' : ''}`);
  if (info.empty) return;

  console.log(`  game: ${describeGame(detectXCLGame(loaded.doc))}`);

  if (info.chunks.length > 0) {
    const types = info.chunks.map(chunk => `${chunk.type} (${chunkName(chunk.type)})`).join(', ');
    console.log(`  chunks: ${types}`);
  }

  console.log(`  vertices: ${info.vertexCount}`);
  console.log(`  triangles: ${info.triangleCount}`);
  console.log(`  surface tags: ${info.surfaceTagCount}`);
  console.log(`  remap rows: ${info.remapRowCount}`);
  console.log(`  zones: ${info.zoneCount}`);
  console.log(`  coll attrs: ${info.collAttrDescCount}`);
  console.log(`  run slots: ${info.runSlotCount}`);
  console.log(`  cells: ${info.cellCols}x${info.cellRows} (${info.cellCount} total)`);
  console.log(`  tri indices: ${info.triIndexCount}`);

  if (info.segmentCount > 0) console.log(`  segments: ${info.segmentCount}`);

  if (options.verbose) {
    const tags = surfaceTagCounts(loaded.doc);
    if (tags.length > 0) console.log(`    tags: ${tags.map(({ tag, count }) => `${surfaceTagLabel(tag)} x${count}`).join(', ')}`);
    for (const chunk of info.chunks) console.log(`    chunk ${chunk.type} ${chunkName(chunk.type)}: offset ${chunk.offset}, size ${chunk.size}`);
  }
};

const toInfoResult = (file: string, loaded: LoadedXCL, info: XCLInfo, options: Options): InfoResult => {
  const ratio = (loaded.sourceSize / loaded.data.length) * 100;
  const container = loaded.container
    ? {
        method: compressionMethodNames[loaded.container.header.method],
        compressedSize: loaded.sourceSize,
        decompressedSize: loaded.data.length,
        ...(options.stats ? { ratio } : {}),
      }
    : {
        method: 'raw',
        compressedSize: loaded.sourceSize,
        decompressedSize: loaded.data.length,
        ...(options.stats ? { ratio: 100 } : {}),
      };

  const detection = info.empty ? null : detectXCLGame(loaded.doc);

  return {
    file,
    ok: true,
    container,
    version: xclVersionNames[info.version],
    empty: info.empty,
    ...(detection === null ? {} : {
      game: detection.game ?? (detection.matches.length > 1 ? 'ambiguous' : 'unknown'),
      gameMatches: detection.matches.map(game => xclGameNames[game]),
    }),
    chunks: info.chunks.map(chunk => ({
      type: chunk.type,
      name: chunkName(chunk.type),
      offset: chunk.offset,
      size: chunk.size,
    })),
    tags: surfaceTagCounts(loaded.doc),
    counts: {
      vertices: info.vertexCount,
      triangles: info.triangleCount,
      surfaceTags: info.surfaceTagCount,
      remapRows: info.remapRowCount,
      zones: info.zoneCount,
      collAttrs: info.collAttrDescCount,
      runSlots: info.runSlotCount,
      cells: info.cellCount,
      triIndices: info.triIndexCount,
      segments: info.segmentCount,
    },
    ...(loaded.warnings.length > 0 ? { warnings: loaded.warnings } : {}),
  };
};

const infoCommand = async (files: string[], options: Options): Promise<ExitCode> => {
  if (files.length === 0) throw new UsageError('info requires at least one file');

  const results: InfoResult[] = [];
  let exitCode = ExitCode.Ok;

  for (const [index, file] of files.entries()) {
    try {
      const loaded = await loadXCL(file, options);
      const info = xclInfo(loaded.doc);
      results.push(toInfoResult(file, loaded, info, options));

      if (!options.quiet && !options.json) {
        if (index > 0) console.log();
        printInfo(file, loaded, info, options);
      }
      reportWarnings(file, loaded.warnings, options);
    } catch (error) {
      if (exitCode === ExitCode.Ok) exitCode = errorExitCode(error);
      results.push({ file, ok: false, error: describeError(error) });

      if (!options.json) {
        console.error(`${file}: ${describeError(error)}`);
        if (options.verbose && error instanceof Error && error.stack) console.error(error.stack);
      }
    }
  }

  if (options.json) console.log(JSON.stringify({ files: results }, null, 2));
  return exitCode;
};

const validateCommand = async (files: string[], options: Options): Promise<ExitCode> => {
  if (files.length === 0) throw new UsageError('validate requires at least one file');

  const results: ValidateResult[] = [];
  let exitCode = ExitCode.Ok;

  for (const [index, file] of files.entries()) {
    let issues: XCLIssue[];

    try {
      const loaded = await loadXCL(file, options);
      issues = [
        ...loaded.warnings,
        ...validateXCL(loaded.doc, {
          acceleration: !options.noAccel,
          ...(options.game === 'auto' ? {} : { game: options.game }),
        }),
      ];
    } catch (error) {
      issues = [{ severity: XCLIssueSeverity.Error, message: describeError(error) }];
      const code = errorExitCode(error);
      if (code !== ExitCode.Validation) exitCode = code;
    }

    if (options.strict) issues = issues.map(issue => issue.severity === XCLIssueSeverity.Warning ? { ...issue, severity: XCLIssueSeverity.Error } : issue);
    const ok = !issues.some(issue => issue.severity === XCLIssueSeverity.Error);
    if (!ok && exitCode === ExitCode.Ok) exitCode = ExitCode.Validation;
    results.push({ file, ok, issues });

    if (!options.json && !options.quiet) {
      if (index > 0) console.log();
      if (issues.length === 0) console.log(`${file}: ok`);
      else {
        const errors = issues.filter(issue => issue.severity === XCLIssueSeverity.Error).length;
        const warnings = issues.length - errors;
        console.log(`${file}: ${errors} error${errors === 1 ? '' : 's'}, ${warnings} warning${warnings === 1 ? '' : 's'}`);
        for (const issue of issues) console.log(`  ${issue.severity}: ${issue.message}`);
      }
    }
  }

  if (options.json) console.log(JSON.stringify({ files: results }, null, 2));
  return exitCode;
};

const decompressCommand = async (files: string[], options: Options): Promise<ExitCode> => {
  if (files.length !== 1) throw new UsageError('decompress requires exactly one input file');
  if (options.raw) throw new UsageError('decompress reads an L5CC container; --raw is not applicable');

  const input = files[0];
  const buf = await readFile(input);
  const l5cc = decompressL5CC(buf);
  const output = options.output ?? defaultOutput('decompress', input, options);
  return writeOutput(output, l5cc.data, options);
};

const exportCommand = async (files: string[], options: Options): Promise<ExitCode> => {
  if (files.length !== 1) throw new UsageError('export requires exactly one input file');

  const loaded = await loadXCL(files[0], options);
  reportWarnings(files[0], loaded.warnings, options);
  
  const text = JSON.stringify(toXCLJSON(loaded.doc), null, options.compact ? undefined : 2) + '\n';
  const output = options.output ?? defaultOutput('export', files[0], options);
  return writeOutput(output, text, options);
};

const importCommand = async (files: string[], options: Options): Promise<ExitCode> => {
  if (files.length !== 1) throw new UsageError('import requires exactly one input file');

  const text = await readFile(files[0], 'utf8');
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new ValidityError(`invalid JSON: ${describeError(error)}`);
  }

  const doc = fromXCLJSON(value);
  const raw = writeXCL(doc);
  const output = options.output ?? defaultOutput('import', files[0], options);
  return writeOutput(output, encodeOutput(raw, options), options);
};

const convertCommand = async (files: string[], options: Options): Promise<ExitCode> => {
  if (files.length !== 1) throw new UsageError('convert requires exactly one input file');

  let target = parseVersion(options.to);
  if (target === undefined) {
    if (options.game === 'ywb') target = XCLVersion.V1;
    else throw new UsageError('convert requires --to v1 or --to v2 (or -g ywb to target V1)');
  }

  const loaded = await loadXCL(files[0], options);
  reportWarnings(files[0], loaded.warnings, options);

  let game: XCLGame;
  if (options.game !== 'auto') game = options.game;
  else if (target === XCLVersion.V2) game = 'yw3';
  else game = resolveGame(loaded.doc, 'auto', options);

  if (target === XCLVersion.V2 && game === 'ywb' && !options.allowYwbV2) {
    throw new UnsupportedDataError('YWB has no V2 XCL files; pass --allow-ywb-v2 to write one anyway');
  }

  const converted = convertXCL(loaded.doc, target, {
    dropSegments: options.dropSegments,
    game,
    allowUnsupportedGameVersion: options.allowYwbV2,
  });
  const raw = writeXCL(converted);
  const output = options.output ?? defaultOutput('convert', files[0], options, xclVersionNames[target].toLowerCase());
  return writeOutput(output, encodeOutput(raw, options), options);
};

const compressCommand = async (files: string[], options: Options): Promise<ExitCode> => {
  if (files.length !== 1) throw new UsageError('compress requires exactly one input file');
  if (options.raw) throw new UsageError('compress writes an L5CC container; --raw is not applicable');

  const data = await readFile(files[0]);
  const packed = compressL5CC(data, parseMethod(options.method));
  const output = options.output ?? defaultOutput('compress', files[0], options);
  return writeOutput(output, packed, options);
};

const rebuildCommand = async (files: string[], options: Options): Promise<ExitCode> => {
  if (files.length !== 1) throw new UsageError('rebuild requires exactly one input file');

  const loaded = await loadXCL(files[0], options);
  reportWarnings(files[0], loaded.warnings, options);

  let doc = rebuildAccelerationXCL(loaded.doc, {
    game: resolveGame(loaded.doc, options.game, options),
    aabb: !options.keepAabb,
    cellSize: !options.keepCellSize,
  });
  if (options.compactZones) doc = compactZonesXCL(doc);

  const raw = writeXCL(doc);
  const output = options.output ?? defaultOutput('rebuild', files[0], options);
  return writeOutput(output, encodeOutput(raw, options), options);
};

const renderCommand = async (files: string[], options: Options): Promise<ExitCode> => {
  if (files.length !== 1) throw new UsageError('render requires exactly one input file');

  const colorBy = parseColorBy(options.colorBy);
  const cell = parseCell(options.cell);

  const loaded = await loadXCL(files[0], options);
  reportWarnings(files[0], loaded.warnings, options);
  if (cell && (cell.x >= loaded.doc.cellCols || cell.z >= loaded.doc.cellRows)) throw new UsageError(`cell ${cell.x},${cell.z} is outside the ${loaded.doc.cellCols}x${loaded.doc.cellRows} grid`);

  const glb = renderXCL(loaded.doc, {
    colorBy,
    segments: options.segments,
    grid: options.grid,
    doubleSided: options.doubleSided,
    ...(cell ? { cell } : {}),
  });
  const output = options.output ?? defaultOutput('render', files[0], options);
  return writeOutput(output, glb, options);
};

const main = async (): Promise<ExitCode> => {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        json: { type: 'boolean', short: 'j' },
        stats: { type: 'boolean', short: 's' },
        quiet: { type: 'boolean', short: 'q' },
        verbose: { type: 'boolean', short: 'v' },
        force: { type: 'boolean', short: 'f' },
        raw: { type: 'boolean' },
        strict: { type: 'boolean' },
        compact: { type: 'boolean' },
        'drop-segments': { type: 'boolean' },
        'keep-aabb': { type: 'boolean' },
        'keep-cell-size': { type: 'boolean' },
        'compact-zones': { type: 'boolean' },
        'no-accel': { type: 'boolean' },
        'allow-ywb-v2': { type: 'boolean' },
        segments: { type: 'boolean' },
        grid: { type: 'boolean' },
        'double-sided': { type: 'boolean' },
        'color-by': { type: 'string' },
        cell: { type: 'string' },
        output: { type: 'string', short: 'o' },
        method: { type: 'string' },
        to: { type: 'string' },
        game: { type: 'string', short: 'g' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'V' },
        ver: { type: 'boolean' },
      },
    });
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    console.error(describeError(error));
    console.error(usage);
    return ExitCode.Usage;
  }

  const game = parseGame(parsed.values.game);
  if (game === null) {
    console.error(`unknown game "${parsed.values.game}"; use auto, yw3, or ywb`);
    console.error(usage);
    return ExitCode.Usage;
  }

  const options: Options = {
    json: Boolean(parsed.values.json),
    stats: Boolean(parsed.values.stats),
    quiet: Boolean(parsed.values.quiet),
    verbose: Boolean(parsed.values.verbose),
    force: Boolean(parsed.values.force),
    raw: Boolean(parsed.values.raw),
    strict: Boolean(parsed.values.strict),
    compact: Boolean(parsed.values.compact),
    dropSegments: Boolean(parsed.values['drop-segments']),
    keepAabb: Boolean(parsed.values['keep-aabb']),
    keepCellSize: Boolean(parsed.values['keep-cell-size']),
    compactZones: Boolean(parsed.values['compact-zones']),
    noAccel: Boolean(parsed.values['no-accel']),
    allowYwbV2: Boolean(parsed.values['allow-ywb-v2']),
    colorBy: String(parsed.values['color-by'] ?? 'zone'),
    segments: Boolean(parsed.values.segments),
    grid: Boolean(parsed.values.grid),
    doubleSided: Boolean(parsed.values['double-sided']),
    cell: parsed.values.cell,
    game,
    output: parsed.values.output,
    method: String(parsed.values.method ?? 'auto'),
    to: parsed.values.to,
    help: Boolean(parsed.values.help),
    version: Boolean(parsed.values.version || parsed.values.ver),
  };

  if (options.help) {
    console.log(usage);
    return ExitCode.Ok;
  }

  if (options.version) {
    console.log(TOOL_VERSION);
    return ExitCode.Ok;
  }

  const [command, ...args] = parsed.positionals;
  if (!command) {
    console.error(usage);
    return ExitCode.Usage;
  }

  switch (command) {
    case 'info':
      return infoCommand(args, options);
    case 'validate':
      return validateCommand(args, options);
    case 'decompress':
      return decompressCommand(args, options);
    case 'export':
      return exportCommand(args, options);
    case 'import':
      return importCommand(args, options);
    case 'convert':
      return convertCommand(args, options);
    case 'rebuild':
      return rebuildCommand(args, options);
    case 'compress':
      return compressCommand(args, options);
    case 'render':
      return renderCommand(args, options);
    default:
      console.error(`unknown command: ${command}`);
      console.error(usage);
      return ExitCode.Usage;
  }
};

void main().then(code => {
  process.exitCode = code;
}).catch(error => {
  console.error(describeError(error));
  if (error instanceof UsageError) console.error(usage);
  if (error instanceof Error && error.stack && process.env.XCL_DEBUG) console.error(error.stack);
  process.exitCode = errorExitCode(error);
});
