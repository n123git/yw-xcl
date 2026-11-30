import { UnsupportedDataError, ValidityError } from './error.js';
import { toHexU32 } from './numconv.js';
import { XCLIssueSeverity, XCLVersion } from './xcl.ts';
import type {
  XCLAABB,
  XCLCell,
  XCLCellSize,
  XCLCollAttrDesc,
  XCLDocument,
  XCLIssue,
  XCLRunSlot,
  XCLSpan,
  XCLSurfaceTag,
  XCLTriangle,
  XCLVertex,
  XCLZone,
} from './xcl.ts';

export type XCLGame = 'yw3' | 'ywb';
export type XCLGameOption = XCLGame | 'auto';
export const xclGames: readonly XCLGame[] = ['yw3', 'ywb'];
export const xclGameNames: Record<XCLGame, 'YW3' | 'YWB'> = {
  yw3: 'YW3',
  ywb: 'YWB',
};

export type XCLRunGroup = 0 | 1 | 2 | 3;
export const xclRunGroupNames: Record<XCLRunGroup, 'floorRun1' | 'floorRun2' | 'wallRun1' | 'wallRun2'> = {
  0: 'floorRun1',
  1: 'floorRun2',
  2: 'wallRun1',
  3: 'wallRun2',
};

export interface XCLRebuildOptions {
  game?: XCLGame; // by default try to detect else yw3
  aabb?: boolean; // recompute from vertex XZ extents
  cellSize?: boolean; // recompute with the version-specific arithmetic
  attrGroup?: (attr: XCLCollAttrDesc, index: number) => number;
}

export interface XCLGameDetection {
  game: XCLGame | null; // set only when exactly one writer matches
  matches: XCLGame[];
  problem?: string;
}

export interface XCLAccelerationValidateOptions {
  game?: XCLGame;
}

export interface XCLValidateOptions extends XCLAccelerationValidateOptions {
  acceleration?: boolean;
}

const ACCELERATION_ISSUE_LIMIT = 500;
const f32 = Math.fround; // we love our shorthand

/*
 * V2 keeps the span in float32 before dividing; V1 divides the double span and rounds the quotient.
 * They differ by at most one ulp.
 * Although, please read the spec, I wrote it for a reason: https://ykw-modding.github.io/yo-docs/modding-resources/file-formats/xcl.html
 */
export const computeXCLCellSize = (version: XCLVersion, aabb: XCLAABB, cols: number, rows: number): XCLCellSize => {
  const spanX = aabb.maxX - aabb.minX;
  const spanZ = aabb.maxZ - aabb.minZ;

  return version === XCLVersion.V2
    ? { x: f32(f32(spanX) / cols), z: f32(f32(spanZ) / rows) }
    : { x: f32(spanX / cols), z: f32(spanZ / rows) };
};

const vertexExtents = (vertices: readonly XCLVertex[]): XCLAABB | null => {
  if (vertices.length === 0) return null;

  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const vertex of vertices) {
    if (vertex.x < minX) minX = vertex.x;
    if (vertex.x > maxX) maxX = vertex.x;
    if (vertex.z < minZ) minZ = vertex.z;
    if (vertex.z > maxZ) maxZ = vertex.z;
  }
  return { minX, minZ, maxX, maxZ };
};

const sameAABB = (a: XCLAABB, b: XCLAABB): boolean => a.minX === b.minX && a.minZ === b.minZ && a.maxX === b.maxX && a.maxZ === b.maxZ;

function touchesTile(x0: number, z0: number, x1: number, z1: number, x2: number, z2: number, minX: number, minZ: number, maxX: number, maxZ: number): boolean {
  if (Math.max(x0, x1, x2) < minX || Math.min(x0, x1, x2) > maxX) return false;
  if (Math.max(z0, z1, z2) < minZ || Math.min(z0, z1, z2) > maxZ) return false;

  const separated = (ax: number, az: number, bx: number, bz: number): boolean => {
    const nx = bz - az;
    const nz = -(bx - ax);
    if (nx === 0 && nz === 0) return false;

    const d0 = x0 * nx + z0 * nz, d1 = x1 * nx + z1 * nz, d2 = x2 * nx + z2 * nz;
    const tMin = Math.min(d0, d1, d2), tMax = Math.max(d0, d1, d2);

    const c0 = minX * nx + minZ * nz, c1 = maxX * nx + minZ * nz;
    const c2 = maxX * nx + maxZ * nz, c3 = minX * nx + maxZ * nz;
    const bMin = Math.min(c0, c1, c2, c3), bMax = Math.max(c0, c1, c2, c3);

    return tMax < bMin || tMin > bMax;
  };

  return !(separated(x0, z0, x1, z1) || separated(x1, z1, x2, z2) || separated(x2, z2, x0, z0));
}

export type DerivedAttrGroups = { groups: Map<number, XCLRunGroup> } | { problem: string };

export const deriveAttrGroups = (doc: XCLDocument): DerivedAttrGroups => {
  const groups = new Map<number, XCLRunGroup>();
  const problem = (message: string): DerivedAttrGroups => ({ problem: message });

  for (let ci = 0; ci < doc.cells.length; ci++) {
    const cell = doc.cells[ci];
    if (cell.listCount === 0) continue;
    if (cell.runSlotIndex >= doc.runSlots.length) return problem(`cell ${ci} references run slot ${cell.runSlotIndex}, but there are ${doc.runSlots.length}`);

    const slot = doc.runSlots[cell.runSlotIndex];
    const spans = [slot.floorRuns[0], slot.floorRuns[1], slot.wallRuns[0], slot.wallRuns[1]];
    for (let gi = 0; gi < 4; gi++) {
      const span = spans[gi];
      if (span.start === 0xFFFF && span.end === 0xFFFF) continue;
      if (span.start === 0xFFFF || span.end === 0xFFFF) return problem(`cell ${ci} has a half-empty span ${span.start}..${span.end}`);
      if (span.start > span.end) return problem(`cell ${ci} has a reversed span ${span.start}..${span.end}`);
      if (span.end >= cell.listCount) return problem(`cell ${ci} has a run spanning ${span.start}..${span.end}, but its list holds ${cell.listCount} entries`);

      for (let k = span.start; k <= span.end; k++) {
        const pos = cell.listStart + k;
        if (pos < 0 || pos >= doc.triIndices.length) return problem(`cell ${ci} lists triangle index ${pos}, but the stored list has ${doc.triIndices.length} entries`);
        const tri = doc.triIndices[pos];
        if (tri >= doc.triangles.length) return problem(`cell ${ci} references triangle ${tri}, but there are ${doc.triangles.length}`);
        const attr = doc.triangles[tri].collAttrIndex;
        if (attr >= doc.collAttrs.length) return problem(`triangle ${tri} references collision attribute ${attr}, but there are ${doc.collAttrs.length}`);
        const known = groups.get(attr);
        if (known !== undefined && known !== gi) return problem(`collision attribute ${attr} appears in run groups ${known} and ${gi}`);
        groups.set(attr, gi as XCLRunGroup);
      }
    }
  }

  return { groups };
};

interface AccelerationTables {
  cells: XCLCell[];
  runSlots: XCLRunSlot[];
  triIndices: number[];
}

type BuiltTables = { tables: AccelerationTables } | { problem: string };
export const tileBound = (
  k: number,
  min: number,
  size: number,
  max: number,
  count: number,
  round: (value: number) => number = value => value,
): number => k >= count ? max : round(min + k * size);

const axisRange = (lo: number, hi: number, min: number, size: number, count: number): [number, number] => {
  if (!(size > 0)) return [0, count - 1];

  const first = Math.max(0, Math.min(count - 1, Math.floor((lo - min) / size)));
  const last = Math.max(0, Math.min(count - 1, Math.floor((hi - min) / size)));
  return [Math.max(0, first - 1), Math.min(count - 1, last + 1)];
};

const buildTables = (
  doc: XCLDocument,
  game: XCLGame,
  aabb: XCLAABB,
  cellSize: XCLCellSize,
  groupOfAttr: (attr: number) => XCLRunGroup | undefined,
): BuiltTables => {
  const cols = doc.cellCols;
  const rows = doc.cellRows;
  if (doc.cells.length !== 0 && doc.cells.length !== cols * rows) return { problem: `cell count ${doc.cells.length} does not match the ${cols} x ${rows} grid` };
  const buckets: number[][][] = Array.from({ length: cols * rows }, () => [[], [], [], []]);
  const eps = game === 'yw3' ? 0.01 : 0;
  const round = game === 'ywb' ? f32 : undefined;

  for (let t = 0; t < doc.triangles.length; t++) {
    const triangle = doc.triangles[t];
    const a = doc.vertices[triangle.v0];
    const b = doc.vertices[triangle.v1];
    const c = doc.vertices[triangle.v2];
    if (a === undefined || b === undefined || c === undefined) return { problem: `triangle ${t} references a vertex outside the vertex buffer` };

    const group = groupOfAttr(triangle.collAttrIndex);
    if (group === undefined) return { problem: `cannot determine the run group of collision attribute ${triangle.collAttrIndex}` };

    const loX = Math.min(a.x, b.x, c.x), hiX = Math.max(a.x, b.x, c.x);
    const loZ = Math.min(a.z, b.z, c.z), hiZ = Math.max(a.z, b.z, c.z);
    const [tx0, tx1] = axisRange(loX, hiX, aabb.minX, cellSize.x, cols);
    const [tz0, tz1] = axisRange(loZ, hiZ, aabb.minZ, cellSize.z, rows);

    for (let tz = tz0; tz <= tz1; tz++) {
      const z0 = tileBound(tz, aabb.minZ, cellSize.z, aabb.maxZ, rows, round);
      const z1 = tileBound(tz + 1, aabb.minZ, cellSize.z, aabb.maxZ, rows, round);
      for (let tx = tx0; tx <= tx1; tx++) {
        const x0 = tileBound(tx, aabb.minX, cellSize.x, aabb.maxX, cols, round);
        const x1 = tileBound(tx + 1, aabb.minX, cellSize.x, aabb.maxX, cols, round);
        if (touchesTile(a.x, a.z, b.x, b.z, c.x, c.z, x0 - eps, z0 - eps, x1 + eps, z1 + eps)) buckets[tz * cols + tx][group].push(t);
      }
    }
  }

  const cells: XCLCell[] = new Array(buckets.length);
  const runSlots: XCLRunSlot[] = [];
  const triIndices: number[] = [];

  let cursor = 0;
  for (let ci = 0; ci < buckets.length; ci++) {
    const groups = buckets[ci];
    let total = 0;
    for (const group of groups) total += group.length;

    if (total === 0) {
      cells[ci] = {
        listStart: doc.cells[ci]?.listStart ?? 0,
        listCount: 0,
        runSlotIndex: 0xFFFF,
        pad: 0xFFFF,
      };
      continue;
    }

    const spans: XCLSpan[] = [];
    let offset = 0;
    for (const group of groups) {
      if (group.length === 0) {
        spans.push({ start: 0xFFFF, end: 0xFFFF });
        continue;
      }
      spans.push({ start: offset, end: offset + group.length - 1 });
      offset += group.length;
    }

    runSlots.push({ floorRuns: [spans[0], spans[1]], wallRuns: [spans[2], spans[3]] });
    cells[ci] = { listStart: cursor, listCount: total, runSlotIndex: runSlots.length - 1, pad: 0 };
    for (const group of groups) for (const t of group) triIndices.push(t);
    cursor += total;
  }

  return { tables: { cells, runSlots, triIndices } };
};

const sameSpan = (a: XCLSpan, b: XCLSpan): boolean => a.start === b.start && a.end === b.end;

const sameTables = (doc: XCLDocument, tables: AccelerationTables): boolean => {
  if (doc.cells.length !== tables.cells.length || doc.runSlots.length !== tables.runSlots.length || doc.triIndices.length !== tables.triIndices.length) return false;

  for (let i = 0; i < doc.cells.length; i++) {
    const a = doc.cells[i], b = tables.cells[i];
    if (a.listCount !== b.listCount || a.runSlotIndex !== b.runSlotIndex || a.pad !== b.pad) return false;
    // a sentinel's listStart is uninitialized junk so dw about diffs if sentinel
    if (a.listCount !== 0 && a.listStart !== b.listStart) return false;
  }

  for (let i = 0; i < doc.runSlots.length; i++) {
    const a = doc.runSlots[i], b = tables.runSlots[i];
    for (let j = 0; j < 2; j++) if (!sameSpan(a.floorRuns[j], b.floorRuns[j]) || !sameSpan(a.wallRuns[j], b.wallRuns[j])) return false;
  }

  for (let i = 0; i < doc.triIndices.length; i++) if (doc.triIndices[i] !== tables.triIndices[i]) return false;
  return true;
};

const detectGameWithGroups = (doc: XCLDocument, groups: Map<number, XCLRunGroup>): XCLGameDetection => {
  if (doc.empty) return { game: null, matches: [] };
  if (doc.cellCols === 0 || doc.cellRows === 0) return { game: null, matches: [], problem: `cell grid is ${doc.cellCols} x ${doc.cellRows}` };
  if (doc.cells.length !== doc.cellCols * doc.cellRows) return { game: null, matches: [], problem: `cell count ${doc.cells.length} does not match the ${doc.cellCols} x ${doc.cellRows} grid` };

  const groupOfAttr = (attr: number): XCLRunGroup | undefined => groups.get(attr);
  const matches: XCLGame[] = [];
  for (const game of xclGames) {
    const built = buildTables(doc, game, doc.aabb, doc.cellSize, groupOfAttr);
    if ('problem' in built) return { game: null, matches: [], problem: built.problem };
    if (sameTables(doc, built.tables)) matches.push(game);
  }

  return { game: matches.length === 1 ? matches[0] : null, matches };
};

export const detectXCLGame = (doc: XCLDocument): XCLGameDetection => {
  const derived = deriveAttrGroups(doc);
  if ('problem' in derived) return { game: null, matches: [], problem: derived.problem };
  return detectGameWithGroups(doc, derived.groups);
};

export const resolveXCLGame = (
  doc: XCLDocument,
  option: XCLGameOption = 'auto',
  onFallback?: (detection: XCLGameDetection) => void,
): XCLGame => {
  if (option !== 'auto') return option;

  const detection = detectXCLGame(doc);
  if (detection.game === null) onFallback?.(detection);
  return detection.game ?? 'yw3';
};

export const rebuildAccelerationXCL = (doc: XCLDocument, options: XCLRebuildOptions = {}): XCLDocument => {
  if (doc.empty) return doc;

  const cols = doc.cellCols;
  const rows = doc.cellRows;
  if (cols === 0 || rows === 0) throw new ValidityError(`cell grid is ${cols} x ${rows}; both dimensions must be non-zero`);
  if (doc.cells.length !== 0 && doc.cells.length !== cols * rows) throw new ValidityError(`cell count is ${doc.cells.length}, but the grid is ${cols} x ${rows}`);
  if (doc.triangles.length === 0) throw new ValidityError('cannot rebuild acceleration data for a document with no triangles');

  const vertexCount = doc.vertices.length;
  for (let i = 0; i < doc.triangles.length; i++) {
    const triangle = doc.triangles[i];
    if (triangle.v0 >= vertexCount || triangle.v1 >= vertexCount || triangle.v2 >= vertexCount) throw new ValidityError(`triangle ${i} references a vertex outside 0..${vertexCount - 1}`);
    if (triangle.collAttrIndex >= doc.collAttrs.length) throw new ValidityError(`triangle ${i} references collision attribute ${triangle.collAttrIndex}, but there are ${doc.collAttrs.length}`);
  }
  for (const vertex of doc.vertices) if (!Number.isFinite(vertex.x) || !Number.isFinite(vertex.z)) throw new ValidityError('vertex coordinates must be finite to rebuild the cell grid');

  const derived = deriveAttrGroups(doc);
  const groupOfAttr = (index: number): XCLRunGroup => {
    if ('groups' in derived) {
      const known = derived.groups.get(index);
      if (known !== undefined) return known;
    }

    if (options.attrGroup !== undefined) {
      const group = options.attrGroup(doc.collAttrs[index], index);
      if (!Number.isInteger(group) || group < 0 || group > 3) throw new ValidityError(`attrGroup returned ${group} for collision attribute ${index}; expected 0..3`);
      return group as XCLRunGroup;
    }

    throw new UnsupportedDataError('problem' in derived ? `${derived.problem}; the stored acceleration data does not describe the current geometry, pass attrGroup` : `cannot derive the run group of collision attribute ${index} (${toHexU32(doc.collAttrs[index].nameHash)}); pass attrGroup`);
  };

  let aabb = doc.aabb;
  if (options.aabb !== false) {
    if (vertexCount === 0) throw new ValidityError('cannot recompute the AABB of a document with no vertices');
    aabb = vertexExtents(doc.vertices)!;
  }

  let cellSize = doc.cellSize;
  if (options.cellSize !== false) cellSize = computeXCLCellSize(doc.version, aabb, cols, rows);
  if (!Number.isFinite(cellSize.x) || !Number.isFinite(cellSize.z)) throw new ValidityError('cell size must be finite to rebuild the cell grid');

  const game = options.game ?? ('groups' in derived ? detectGameWithGroups(doc, derived.groups).game : null) ?? 'yw3';
  const built = buildTables(doc, game, aabb, cellSize, groupOfAttr);
  if ('problem' in built) throw new UnsupportedDataError(built.problem);

  return { ...doc, aabb, cellSize, ...built.tables };
};

const formatAABB = (aabb: XCLAABB): string => `(${aabb.minX}, ${aabb.minZ})..(${aabb.maxX}, ${aabb.maxZ})`;
const formatCellSize = (cellSize: XCLCellSize): string => `${cellSize.x} x ${cellSize.z}`;
const formatCell = (cell: XCLCell | undefined): string => cell === undefined
  ? 'nothing'
  : `{ listStart: ${cell.listStart}, listCount: ${cell.listCount}, runSlotIndex: ${cell.runSlotIndex}, pad: ${toHexU32(cell.pad)} }`;
const formatSlot = (slot: XCLRunSlot | undefined): string => slot === undefined
  ? 'nothing'
  : `{ floor: ${slot.floorRuns.map(span => `${span.start}..${span.end}`).join(', ')}, wall: ${slot.wallRuns.map(span => `${span.start}..${span.end}`).join(', ')} }`;
const sameSlot = (a: XCLRunSlot, b: XCLRunSlot): boolean => {
  for (let i = 0; i < 2; i++) if (!sameSpan(a.floorRuns[i], b.floorRuns[i]) || !sameSpan(a.wallRuns[i], b.wallRuns[i])) return false;
  return true;
};

const compareTables = (doc: XCLDocument, tables: AccelerationTables, game: XCLGame, error: (message: string) => void): void => {
  const name = xclGameNames[game];

  let cellDiffs = 0;
  for (let i = 0; i < Math.max(doc.cells.length, tables.cells.length); i++) {
    const actual = doc.cells[i], expected = tables.cells[i];
    const same = actual !== undefined && expected !== undefined
      && actual.listCount === expected.listCount
      && actual.runSlotIndex === expected.runSlotIndex
      && actual.pad === expected.pad
      && (actual.listCount === 0 || actual.listStart === expected.listStart);
    if (same) continue;
    if (cellDiffs < 4) error(`cell ${i} does not match the ${name} writer: expected ${formatCell(expected)}, got ${formatCell(actual)}`);
    cellDiffs++;
  }
  if (cellDiffs > 4) error(`${cellDiffs - 4} more cells do not match the ${name} writer`);

  let slotDiffs = 0;
  for (let i = 0; i < Math.max(doc.runSlots.length, tables.runSlots.length); i++) {
    const actual = doc.runSlots[i], expected = tables.runSlots[i];
    if (actual !== undefined && expected !== undefined && sameSlot(actual, expected)) continue;
    if (slotDiffs < 4) error(`run slot ${i} does not match the ${name} writer: expected ${formatSlot(expected)}, got ${formatSlot(actual)}`);
    slotDiffs++;
  }
  if (slotDiffs > 4) error(`${slotDiffs - 4} more run slots do not match the ${name} writer`);

  if (doc.triIndices.length !== tables.triIndices.length) {
    error(`triangle-index list has ${doc.triIndices.length} entries, but the ${name} writer produces ${tables.triIndices.length}`);
    return;
  }

  let first = -1, triDiffs = 0;
  for (let i = 0; i < doc.triIndices.length; i++) {
    if (doc.triIndices[i] === tables.triIndices[i]) continue;
    if (first < 0) first = i;
    triDiffs++;
  }
  if (triDiffs > 0) error(`triangle-index list differs from the ${name} writer at ${triDiffs} position${triDiffs === 1 ? '' : 's'}; first at ${first} (expected ${tables.triIndices[first]}, got ${doc.triIndices[first]})`);
};

export const validateAccelerationXCL = (doc: XCLDocument, options: XCLAccelerationValidateOptions = {}): XCLIssue[] => {
  const issues: XCLIssue[] = [];
  let omitted = 0;
  const add = (severity: XCLIssueSeverity, message: string): void => {
    if (issues.length < ACCELERATION_ISSUE_LIMIT) issues.push({ severity, message });
    else omitted++;
  };
  const error = (message: string): void => add(XCLIssueSeverity.Error, message);
  const warning = (message: string): void => add(XCLIssueSeverity.Warning, message);

  if (doc.empty) return issues;

  const cols = doc.cellCols;
  const rows = doc.cellRows;
  if (cols === 0 || rows === 0) {
    error(`cell grid is ${cols} x ${rows}; both dimensions must be non-zero`);
    return issues;
  }
  const gridOk = doc.cells.length === cols * rows;
  if (!gridOk) error(`cell count is ${doc.cells.length}, but the grid is ${cols} x ${rows}`);

  for (let i = 0; i < doc.vertices.length; i++) {
    const vertex = doc.vertices[i];
    if (!Number.isFinite(vertex.x) || !Number.isFinite(vertex.y) || !Number.isFinite(vertex.z)) {
      error(`vertex ${i} has a non-finite coordinate`);
      break;
    }
  }

  const extents = vertexExtents(doc.vertices);
  if (extents !== null && !sameAABB(extents, doc.aabb)) warning(`stored AABB ${formatAABB(doc.aabb)} does not match the vertex extents ${formatAABB(extents)}`);

  const canonicalCellSize = computeXCLCellSize(doc.version, doc.aabb, cols, rows);
  if (canonicalCellSize.x !== doc.cellSize.x || canonicalCellSize.z !== doc.cellSize.z) warning(`stored cell size ${formatCellSize(doc.cellSize)} does not match the ${doc.version === XCLVersion.V2 ? 'V2' : 'V1'} formula ${formatCellSize(canonicalCellSize)}`);

  const derived = deriveAttrGroups(doc);
  let game: XCLGame | null = options.game ?? null;
  if (game === null) {
    if ('problem' in derived) error(`cannot check the acceleration writer: ${derived.problem}`);
    else {
      const detection = detectGameWithGroups(doc, derived.groups);
      if (detection.problem !== undefined) error(`cannot check the acceleration writer: ${detection.problem}`);
      else if (detection.matches.length === 0) error('acceleration data matches neither the YW3 nor the YWB writer; rebuild it');
      else game = detection.matches[0];
    }
  } else if ('problem' in derived) {
    error(`cannot check the ${xclGameNames[game]} writer: ${derived.problem}`);
    game = null;
  }

  if (game !== null && 'groups' in derived && gridOk) {
    const built = buildTables(doc, game, doc.aabb, doc.cellSize, attr => derived.groups.get(attr));
    if ('problem' in built) error(`cannot check the ${xclGameNames[game]} writer: ${built.problem}`);
    else compareTables(doc, built.tables, game, error);
  }

  const nonSentinel: XCLCell[] = [];
  const listedTriangles = new Set<number>();
  const triangleGroups = new Map<number, number>();
  const ranges: Array<{ start: number; end: number }> = [];
  let slotOrdinal = 0;

  for (let i = 0; i < doc.cells.length; i++) {
    const cell = doc.cells[i];
    if (cell.listCount === 0) {
      if (cell.runSlotIndex !== 0xFFFF) error(`sentinel cell ${i} has run slot ${cell.runSlotIndex}, expected 0xFFFF`);
      if (cell.pad !== 0xFFFF) error(`sentinel cell ${i} has pad ${toHexU32(cell.pad)}, expected 0xFFFF`);
      continue;
    }

    nonSentinel.push(cell);
    if (cell.pad !== 0 && cell.pad !== 0xFFFF) warning(`cell ${i} has pad ${toHexU32(cell.pad)}, expected 0x0000 or 0xFFFF`);
    if (cell.runSlotIndex !== slotOrdinal) error(`cell ${i} uses run slot ${cell.runSlotIndex}, expected ${slotOrdinal} for the ${slotOrdinal}th non-sentinel cell`);
    slotOrdinal++;

    if (cell.runSlotIndex >= doc.runSlots.length) {
      error(`cell ${i} references run slot ${cell.runSlotIndex}, but there are ${doc.runSlots.length}`);
      ranges.push({ start: cell.listStart, end: cell.listStart + cell.listCount });
      continue;
    }

    if (cell.listStart + cell.listCount > doc.triIndices.length) {
      error(`cell ${i} covers triangle indices ${cell.listStart}..${cell.listStart + cell.listCount - 1}, but the list has ${doc.triIndices.length}`);
      ranges.push({ start: cell.listStart, end: cell.listStart + cell.listCount });
      continue;
    }

    const slot = doc.runSlots[cell.runSlotIndex];
    const spans = [slot.floorRuns[0], slot.floorRuns[1], slot.wallRuns[0], slot.wallRuns[1]];
    let expected = 0;
    for (let gi = 0; gi < 4; gi++) {
      const span = spans[gi];
      if (span.start === 0xFFFF && span.end === 0xFFFF) continue;
      if (span.start === 0xFFFF || span.end === 0xFFFF) {
        error(`cell ${i} group ${gi} has a half-empty span ${span.start}..${span.end}`);
        continue;
      }
      if (span.start > span.end) {
        error(`cell ${i} group ${gi} has a reversed span ${span.start}..${span.end}`);
        continue;
      }
      if (span.start !== expected) error(`cell ${i} group ${gi} starts at ${span.start}, expected ${expected} (groups must be concatenated in order 0..3)`);
      if (span.end >= cell.listCount) {
        error(`cell ${i} group ${gi} spans ${span.start}..${span.end}, but its list holds ${cell.listCount} entries`);
        continue;
      }

      let previous = -1;
      for (let k = span.start; k <= span.end; k++) {
        const tri = doc.triIndices[cell.listStart + k];
        if (tri >= doc.triangles.length) {
          error(`cell ${i} lists triangle ${tri}, but there are ${doc.triangles.length}`);
          continue;
        }
        listedTriangles.add(tri);
        if (tri <= previous) error(`cell ${i} group ${gi} is not sorted by triangle index at position ${k} (${previous} then ${tri})`);
        previous = tri;

        const known = triangleGroups.get(tri);
        if (known === undefined) triangleGroups.set(tri, gi);
        else if (known !== gi) error(`triangle ${tri} appears in run groups ${known} and ${gi}`);
      }
      expected = span.end + 1;
    }
    if (expected !== cell.listCount) error(`cell ${i} run spans cover ${expected} of its ${cell.listCount} entries`);

    ranges.push({ start: cell.listStart, end: cell.listStart + cell.listCount });
  }

  if (doc.runSlots.length !== nonSentinel.length) error(`run slot count is ${doc.runSlots.length}, but ${nonSentinel.length} cells are non-sentinel`);

  if (listedTriangles.size < doc.triangles.length) {
    const missing: number[] = [];
    for (let i = 0; i < doc.triangles.length && missing.length < 8; i++) if (!listedTriangles.has(i)) missing.push(i);
    const more = doc.triangles.length - listedTriangles.size - missing.length;
    warning(`${doc.triangles.length - listedTriangles.size} triangles are not listed in any cell (${missing.join(', ')}${more > 0 ? `, ... ${more} more` : ''})`);
  }

  ranges.sort((a, b) => a.start - b.start);
  let cursor = 0;
  let rangeProblem = false;
  for (const range of ranges) {
    if (range.start < cursor) {
      error(`cell triangle-index ranges overlap at index ${range.start}`);
      rangeProblem = true;
      break;
    }
    if (range.start > cursor) {
      error(`cell triangle-index ranges have a gap at index ${cursor}..${range.start - 1}`);
      rangeProblem = true;
      break;
    }
    cursor = range.end;
  }
  if (!rangeProblem && cursor !== doc.triIndices.length) warning(`cell lists end at ${cursor}, but the triangle-index list has ${doc.triIndices.length} entries`);

  if (omitted > 0) issues.push({ severity: XCLIssueSeverity.Warning, message: `${omitted} additional acceleration issues omitted` });
  return issues;
};

export const compactZonesXCL = (doc: XCLDocument): XCLDocument => {
  if (doc.empty) return doc;

  for (let i = 0; i < doc.triangles.length; i++) if (doc.triangles[i].zoneIndex >= doc.zones.length) throw new ValidityError(`triangle ${i} references zone ${doc.triangles[i].zoneIndex}, but there are ${doc.zones.length}`);

  let row = 0;
  for (let i = 0; i < doc.zones.length; i++) {
    const zone = doc.zones[i];
    if (zone.firstRow !== row) throw new ValidityError(`zone ${i} starts at row ${zone.firstRow}, expected ${row}`);
    if (zone.firstRow + zone.rowCount > doc.remap.length) throw new ValidityError(`zone ${i} covers rows past the end of the remap array`);
    row += zone.rowCount;
  }
  if (row !== doc.remap.length) throw new ValidityError(`zones cover ${row} remap rows, but the remap array has ${doc.remap.length}`);
  for (let i = 0; i < doc.remap.length; i++) if (doc.remap[i] >= doc.surfaceTags.length) throw new ValidityError(`remap row ${i} references surface tag ${doc.remap[i]}, but there are ${doc.surfaceTags.length}`);

  const zoneKey = (zone: XCLZone): string => {
    const parts: string[] = [];
    for (let r = zone.firstRow; r < zone.firstRow + zone.rowCount; r++) {
      const entry = doc.surfaceTags[doc.remap[r]];
      parts.push(`${entry.tag}:${entry.value}`);
    }
    return parts.join('|');
  };

  const representative = new Array<number>(doc.zones.length);
  const keyToRep = new Map<string, number>();
  for (let i = 0; i < doc.zones.length; i++) {
    const key = zoneKey(doc.zones[i]);
    const rep = keyToRep.get(key) ?? i;
    representative[i] = rep;
    if (rep === i) keyToRep.set(key, i);
  }

  const survives = new Array<boolean>(doc.zones.length).fill(false);
  for (const triangle of doc.triangles) survives[representative[triangle.zoneIndex]] = true;

  const newZoneIndex = new Map<number, number>();
  const zones: XCLZone[] = [];
  const remap: number[] = [];
  for (let i = 0; i < doc.zones.length; i++) {
    if (representative[i] !== i || !survives[i]) continue;
    const zone = doc.zones[i];
    newZoneIndex.set(i, zones.length);
    zones.push({ firstRow: remap.length, rowCount: zone.rowCount });
    for (let r = zone.firstRow; r < zone.firstRow + zone.rowCount; r++) remap.push(doc.remap[r]);
  }

  const triangles: XCLTriangle[] = doc.triangles.map(triangle => {
    const index = newZoneIndex.get(representative[triangle.zoneIndex]);
    if (index === undefined) throw new Error('compaction dropped a referenced zone');
    return { ...triangle, zoneIndex: index };
  });

  const usedTags = new Set(remap);
  const newTagIndex = new Map<number, number>();
  const surfaceTags: XCLSurfaceTag[] = [];
  for (let i = 0; i < doc.surfaceTags.length; i++) {
    if (!usedTags.has(i)) continue;
    newTagIndex.set(i, surfaceTags.length);
    surfaceTags.push(doc.surfaceTags[i]);
  }
  for (let i = 0; i < remap.length; i++) {
    const index = newTagIndex.get(remap[i]);
    if (index === undefined) throw new Error('compaction dropped a used surface tag');
    remap[i] = index;
  }

  return { ...doc, zones, remap, surfaceTags, triangles };
};
