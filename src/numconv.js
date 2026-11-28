const hexToDec = n => +n; // fails on BigInt!
const toHex = n => '0x' + n.toString(16).toUpperCase();
const toHexPrefixless = n => n.toString(16).toUpperCase();
const toHexU32 = n => '0x' + (n >>> 0).toString(16).toUpperCase().padStart(8, '0');

const toU32 = n => n >>> 0;
const toI32 = n => n | 0;
const toU8 = n => n & 0xFF;
const toI8 = n => (n << 32 - 8) >> 32 - 8;
const toU16 = n => n & 0xFFFF;
const toI16 = n => (n << 32 - 16) >> 32 - 16;
const toSigned = (n, b) => (n << 32 - b) >> 32 - b;
const toUnsigned = (n, b) => (n << (32 - b)) >>> (32 - b);

export { hexToDec, toHex, toHexPrefixless, toHexU32, toU32, toI32, toU8, toI8, toU16, toI16, toSigned, toUnsigned };