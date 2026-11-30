import { crc32String } from './algorithms/crc32.js';
import { deriveAttrGroups, tileBound, xclRunGroupNames } from './acceleration.ts';
import type { XCLRunGroup } from './acceleration.ts';
import { BinaryWriter } from './binary.js';
import { UnsupportedDataError, ValidityError } from './error.js';
import { toHexU32 } from './numconv.js';
import { segmentLabel } from './segment-names.ts';
import { surfaceTagLabel } from './surface-tags.ts';
import { align4, xclVersionNames } from './xcl.ts';
import type { XCLDocument, XCLSurfaceTag } from './xcl.ts';

/*
 * render cmd not export because this is lossy; it's just a visualisation option
 * renders an XCL as GLB (binary gltf)
 */

type RGB = [number, number, number];
export type XCLColorMode = 'zone' | 'attr' | 'rungroup';
export const xclColorModes: readonly XCLColorMode[] = ['zone', 'attr', 'rungroup'];
export interface XCLRenderCell { x: number; z: number; };
export interface XCLRenderOptions {
  colorBy?: XCLColorMode; // default zone
  segments?: boolean;
  grid?: boolean; // outline every non-sentinel cell
  cell?: XCLRenderCell; // only the triangles listed in this tile (and its outline)
  doubleSided?: boolean; // self-explanatory; render double sided
}
const runGroupHues = [210, 170, 25, 340];
const runGroupNone = Object.keys(xclRunGroupNames).length;

/*
 * we use hsl as a simple (although pretty bad) colour space for making colours
 * but you need linear RGB for glTF so we convert to it
 * (and yeah i could go for say oklch but hsl is simple and works well enough)
 */
const hslToLinear = (hue: number, saturation: number, lightness: number): RGB => {
  const a = saturation * Math.min(lightness, 1 - lightness);
  const channel = (n: number): number => {
    const k = (n + hue / 30) % 12;
    const srgb = lightness - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  return [channel(0), channel(8), channel(4)];
};

const colorOf = (content: string): RGB => hslToLinear(crc32String(content) % 360, 0.6, 0.55);
enum ComponentType { // see spec @ https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html
  UnsignedShort = 5123,
  Float = 5126,
}

enum BufferTarget {
  Array = 34962,
  ElementArray = 34963,
}

enum PrimitiveMode {
  Lines = 1,
  Triangles = 4,
}

interface GLBPrimitive {
  attributes: { POSITION: number };
  indices?: number;
  material: number;
  mode: PrimitiveMode;
}

interface GLBMaterial {
  name: string;
  color: RGB;
  doubleSided: boolean;
  extras?: Record<string, unknown>;
}

interface BucketInfo {
  name: string;
  color: RGB;
  extras: Record<string, unknown>;
}

interface TriangleGroup {
  name: string;
  triangles: number[];
}

const GLB_MAGIC = 0x46546C67;
const GLB_VERSION = 2;
const GLB_CHUNK_JSON = 0x4E4F534A;
const GLB_CHUNK_BIN = 0x004E4942;
const GLB_HEADER_SIZE = 12;
const CHUNK_HEADER_SIZE = 8;

class GLBBuilder {
  #bin = new BinaryWriter();
  #bufferViews: object[] = [];
  #accessors: object[] = [];
  #materials: object[] = [];
  #meshes: object[] = [];
  #nodes: object[] = [];

  #addBufferView(start: number, target: BufferTarget): number {
    this.#bin.align(4);
    return this.#bufferViews.push({ buffer: 0, byteOffset: start, byteLength: this.#bin.length - start, target }) - 1;
  }

  addPositions(positions: Float32Array): number {
    const start = this.#bin.length;
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    positions.forEach((value, i) => {
      this.#bin.f32(value);
      min[i % 3] = Math.min(min[i % 3], value);
      max[i % 3] = Math.max(max[i % 3], value);
    });
    const bufferView = this.#addBufferView(start, BufferTarget.Array);
    return this.#accessors.push({ bufferView, componentType: ComponentType.Float, count: positions.length / 3, type: 'VEC3', min, max }) - 1;
  }

  addIndices(indices: number[]): number {
    const start = this.#bin.length;
    for (const index of indices) this.#bin.u16(index);
    const bufferView = this.#addBufferView(start, BufferTarget.ElementArray);
    return this.#accessors.push({ bufferView, componentType: ComponentType.UnsignedShort, count: indices.length, type: 'SCALAR' }) - 1;
  }

  addMaterial({ name, color, doubleSided, extras }: GLBMaterial, lines = false): number {
    return this.#materials.push({
      name,
      doubleSided,
      pbrMetallicRoughness: { baseColorFactor: [...color, 1], metallicFactor: 0, roughnessFactor: 1 },
      ...(lines ? { emissiveFactor: color } : {}),
      ...(extras === undefined ? {} : { extras }),
    }) - 1;
  }

  addNode(name: string, primitives: GLBPrimitive[]): number {
    const mesh = this.#meshes.push({ name, primitives }) - 1;
    return this.#nodes.push({ name, mesh }) - 1;
  }

  build(roots: number[], sceneExtras: Record<string, unknown>): Uint8Array {
    const bin = this.#bin.align(4).finish();
    const json = new TextEncoder().encode(JSON.stringify({
      asset: { version: '2.0', generator: 'yw-xcl' }, // yw-xcl sounds like a cool tool by a cool dude, wonder what that does :p
      scene: 0,
      scenes: [{ nodes: roots, extras: sceneExtras }],
      nodes: this.#nodes,
      meshes: this.#meshes,
      materials: this.#materials,
      accessors: this.#accessors,
      bufferViews: this.#bufferViews,
      buffers: [{ byteLength: bin.length }],
    }));
    const jsonLength = align4(json.length);

    const out = new BinaryWriter(GLB_HEADER_SIZE + CHUNK_HEADER_SIZE + jsonLength + CHUNK_HEADER_SIZE + bin.length);
    out.u32(GLB_MAGIC).u32(GLB_VERSION);
    const totalLengthAt = out.reserveU32();
    out.u32(jsonLength).u32(GLB_CHUNK_JSON).bytes(json).align(4, 0x20);
    out.u32(bin.length).u32(GLB_CHUNK_BIN).bytes(bin);
    out.patchU32(totalLengthAt, out.length);
    return out.finish();
  }
}

const zoneTags = (doc: XCLDocument, zoneIndex: number): XCLSurfaceTag[] => {
  const zone = doc.zones[zoneIndex];
  if (zone === undefined) throw new ValidityError(`a triangle references zone ${zoneIndex}, but there are ${doc.zones.length}`);

  const tags: XCLSurfaceTag[] = [];
  for (let row = zone.firstRow; row < zone.firstRow + zone.rowCount; row++) {
    const tag = doc.surfaceTags[doc.remap[row]];
    if (tag === undefined) throw new ValidityError(`zone ${zoneIndex} row ${row} does not resolve to a surface tag`);
    tags.push(tag);
  }
  return tags;
};

const describeBucket = (doc: XCLDocument, mode: XCLColorMode, key: number): BucketInfo => {
  switch (mode) {
    case 'zone': {
      const tags = zoneTags(doc, key);
      const text = tags.map(({ tag, value }) => `${surfaceTagLabel(tag)}=${value}`).join(' ');
      return {
        name: text === '' ? `zone ${key}` : `zone ${key}: ${text}`,
        color: colorOf(text),
        extras: { zone: key, tags: tags.map(({ tag, value }) => ({ tag: surfaceTagLabel(tag), hash: toHexU32(tag), value })) },
      };
    }
    case 'attr': {
      const attr = doc.collAttrs[key];
      if (attr === undefined) throw new ValidityError(`a triangle references collision attribute ${key}, but there are ${doc.collAttrs.length}`);
      const nameHash = toHexU32(attr.nameHash);
      return {
        name: `attr ${key} (${nameHash})`,
        color: colorOf(nameHash),
        extras: { attr: key, nameHash, groupHash: toHexU32(attr.groupHash), meshClass: toHexU32(attr.meshClass) },
      };
    }
    case 'rungroup':
      return key === runGroupNone
        ? { name: 'no run group', color: hslToLinear(0, 0, 0.5), extras: { runGroup: null } }
        : { name: xclRunGroupNames[key as XCLRunGroup], color: hslToLinear(runGroupHues[key], 0.6, 0.55), extras: { runGroup: key } };
  }
};

const bucketKey = (doc: XCLDocument, mode: XCLColorMode, triangle: number, runGroups: ReadonlyMap<number, XCLRunGroup>): number => {
  const { zoneIndex, collAttrIndex } = doc.triangles[triangle];
  switch (mode) {
    case 'zone':
      return zoneIndex;
    case 'attr':
      return collAttrIndex;
    case 'rungroup':
      return runGroups.get(collAttrIndex) ?? runGroupNone;
  }
};

const checkGeometry = (doc: XCLDocument): void => {
  doc.vertices.forEach(({ x, y, z }, i) => {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) throw new ValidityError(`vertex ${i} has a non-finite coordinate`);
  });
  doc.triangles.forEach(({ v0, v1, v2 }, i) => {
    if (v0 >= doc.vertices.length || v1 >= doc.vertices.length || v2 >= doc.vertices.length) throw new ValidityError(`triangle ${i} references a vertex outside range 0..${doc.vertices.length - 1}`);
  });
};

const cellOutlines = (doc: XCLDocument, cellIndices: number[], y: number): Float32Array => {
  const { aabb, cellSize, cellCols, cellRows } = doc;
  const out = new Float32Array(cellIndices.length * 8 * 3);
  cellIndices.forEach((cellIndex, n) => {
    const tx = cellIndex % cellCols;
    const tz = Math.floor(cellIndex / cellCols);
    const x0 = tileBound(tx, aabb.minX, cellSize.x, aabb.maxX, cellCols);
    const x1 = tileBound(tx + 1, aabb.minX, cellSize.x, aabb.maxX, cellCols);
    const z0 = tileBound(tz, aabb.minZ, cellSize.z, aabb.maxZ, cellRows);
    const z1 = tileBound(tz + 1, aabb.minZ, cellSize.z, aabb.maxZ, cellRows);
    out.set([x0, y, z0, x1, y, z0, x1, y, z0, x1, y, z1, x1, y, z1, x0, y, z1, x0, y, z1, x0, y, z0], n * 8 * 3);
  });
  return out;
};

const splitBySegment = (doc: XCLDocument, triangles: number[]): TriangleGroup[] => {
  if (doc.segmentData === undefined) throw new UnsupportedDataError('segments requires an XCL with segment data (V2 files with a TypeID 5 chunk)');

  const segments = doc.segmentData.segments.map(({ nameHash, collAttrIndices }) => ({
    name: segmentLabel(nameHash),
    attrs: new Set(collAttrIndices),
    triangles: [] as number[],
  }));
  const unsegmented: number[] = [];

  for (const triangle of triangles) {
    const attr = doc.triangles[triangle].collAttrIndex;
    const owners = segments.filter(segment => segment.attrs.has(attr));
    for (const owner of owners) owner.triangles.push(triangle);
    if (owners.length === 0) unsegmented.push(triangle);
  }

  return [...segments, { name: 'unsegmented', triangles: unsegmented }].filter(group => group.triangles.length > 0);
};

export const renderXCL = (doc: XCLDocument, options: XCLRenderOptions = {}): Uint8Array => {
  if (doc.empty || doc.triangles.length === 0) throw new UnsupportedDataError('nothing to render; the XCL has no triangles');
  checkGeometry(doc);

  const colorBy = options.colorBy ?? 'zone';
  const doubleSided = options.doubleSided ?? false;

  let runGroups: ReadonlyMap<number, XCLRunGroup> = new Map();
  if (colorBy === 'rungroup') {
    const derived = deriveAttrGroups(doc);
    if ('problem' in derived) throw new ValidityError(`cannot derive run groups: ${derived.problem}`);
    runGroups = derived.groups;
  }

  let cellIndex: number | undefined;
  let selected = doc.triangles.map((_, i) => i);
  if (options.cell !== undefined) {
    const { x, z } = options.cell;
    if (!Number.isInteger(x) || !Number.isInteger(z) || x < 0 || z < 0 || x >= doc.cellCols || z >= doc.cellRows)
      throw new ValidityError(`cell (${x}, ${z}) is outside the ${doc.cellCols}x${doc.cellRows} grid`);

    cellIndex = z * doc.cellCols + x;
    const cell = doc.cells[cellIndex];
    if (cell === undefined || cell.listCount === 0) throw new ValidityError(`cell (${x}, ${z}) lists no triangles`);
    selected = doc.triIndices.slice(cell.listStart, cell.listStart + cell.listCount);
    const bad = selected.find(triangle => triangle >= doc.triangles.length);
    if (bad !== undefined) throw new ValidityError(`cell (${x}, ${z}) lists triangle ${bad}, but there are ${doc.triangles.length}`);
  }

  const positions = new Float32Array(doc.vertices.length * 3);
  doc.vertices.forEach(({ x, y, z }, i) => positions.set([x, y, z], i * 3));

  const builder = new GLBBuilder();
  const positionAccessor = builder.addPositions(positions);
  const materials = new Map<number, number>();
  const materialFor = (key: number): number => {
    let material = materials.get(key);
    if (material === undefined) {
      material = builder.addMaterial({ ...describeBucket(doc, colorBy, key), doubleSided });
      materials.set(key, material);
    }
    return material;
  };

  const groups: TriangleGroup[] = options.segments ? splitBySegment(doc, selected) : [{ name: 'collision', triangles: selected }];
  const roots = groups.map(({ name, triangles }) => {
    const buckets = new Map<number, number[]>();
    for (const triangle of triangles) {
      const key = bucketKey(doc, colorBy, triangle, runGroups);
      const bucket = buckets.get(key);
      if (bucket === undefined) buckets.set(key, [triangle]);
      else bucket.push(triangle);
    }

    const primitives = [...buckets].sort(([a], [b]) => a - b).map(([key, bucketTriangles]): GLBPrimitive => ({
      attributes: { POSITION: positionAccessor },
      indices: builder.addIndices(bucketTriangles.flatMap(triangle => {
        const { v0, v1, v2 } = doc.triangles[triangle];
        return [v0, v1, v2];
      })),
      material: materialFor(key),
      mode: PrimitiveMode.Triangles,
    }));
    return builder.addNode(name, primitives);
  });

  let outlined: number[] = [];
  if (options.grid) outlined = doc.cells.flatMap((cell, i) => cell.listCount > 0 ? [i] : []);
  else if (cellIndex !== undefined) outlined = [cellIndex];
  if (outlined.length > 0) {
    const minY = doc.vertices.reduce((min, vertex) => Math.min(min, vertex.y), Infinity);
    roots.push(builder.addNode('grid', [{
      attributes: { POSITION: builder.addPositions(cellOutlines(doc, outlined, minY)) },
      material: builder.addMaterial({ name: 'grid', color: [1, 1, 1], doubleSided: true }, true),
      mode: PrimitiveMode.Lines,
    }]));
  }

  return builder.build(roots, {
    version: xclVersionNames[doc.version],
    aabb: doc.aabb,
    cellSize: doc.cellSize,
    cells: { cols: doc.cellCols, rows: doc.cellRows },
    colorBy,
  });
};
