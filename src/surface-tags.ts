import { toHexU32 } from './numconv.js';

export const surfaceTagHashes = {
  SOUND: 0x0FDA0134,
  SHADOW: 0x858E45AB,
  RALCAM: 0xD706EED3,
  CHRTYP: 0x5A2E3C45,
  wal: 0x961DD052,
  MINMAPNAM: 0x6D61A356,
  fltg: 0xE6410D8E,
  MESHCULL: 0xE3602D60,
  CMRCOLON: 0xE58B8629,
  ENV: 0x65E20073,
  MESHON: 0xD3A32C41,
} as const;

export type XCLSurfaceTagName = keyof typeof surfaceTagHashes;

// {hash: name} excluding 0xC7CB7332 because its name is unknown
export const surfaceTagNames: Readonly<Record<number, XCLSurfaceTagName>> = Object.freeze(Object.fromEntries(Object.entries(surfaceTagHashes).map(([name, hash]) => [hash, name])) as Record<number, XCLSurfaceTagName>);
export const surfaceTagHash = (name: string): number | undefined => Object.hasOwn(surfaceTagHashes, name) ? surfaceTagHashes[name as XCLSurfaceTagName] : undefined; // {name: hash}
export const surfaceTagName = (tag: number): XCLSurfaceTagName | undefined => surfaceTagNames[tag];// {hash: name ?? undefined}
export const surfaceTagLabel = (tag: number): string => surfaceTagName(tag) ?? toHexU32(tag); // {hash: name ?? hexString}
