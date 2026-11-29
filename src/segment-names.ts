import { crc32String } from './algorithms/crc32.js';
import { toHexU32 } from './numconv.js';

/*
 * list of all (used) area codes of map segments
 * (see XCL spec @ https://ykw-modding.github.io/yo-docs/modding-resources/file-formats/xcl.html)
 * we store here because SegmentData only stores their CRC-32B hash
 */
export const segmentAreaCodes: readonly string[] = [
  'P01', 'P02', 'P03', 'P04', 'P05', 'P06', 'P07', 'P08', 'P10', 'P11', 'P21',
  'PY1', 'PY2', 'PY3', 'PY4', 'PY5',
  'Q01', 'Q10',
  'ZN1', 'ZNT',
  'L01',
  'LC1', 'LC2', 'LC3',
  'LO1', 'LO2', 'LO3',
  'GY1', 'GY2', 'GY3', 'GY4',
  'NK1', 'NK2',
  'S01', 'S02', 'S03', 'S04', 'S05', 'S06', 'S07', 'S08',
  'JP2',
  'SH1', 'SH2',
  'ORG', 'CIR', 'CR1', 'DOF', 'DON', 'E01', 'FES', 'BQ1', 'G01', 'R01', 'Y01', 'YS1', 'Z00', // all in one line because this array is already big enough
];

export const segmentNames: Readonly<Record<number, string>> = Object.freeze(Object.fromEntries(segmentAreaCodes.map(code => [crc32String(code), code]))); // {hash: areaCode}
export const segmentName = (hash: number): string | undefined => segmentNames[hash]; // {hash: areaCode ?? undefined}
export const segmentLabel = (hash: number): string => segmentName(hash) ?? toHexU32(hash); // {hash: areaCode ?? hexString}
