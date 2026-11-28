const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });
const encodeUTF8 = s => utf8Encoder.encode(s);
const decodeUTF8 = b => utf8Decoder.decode(b);

// TextDecoder('ascii') is windows-1252 NOT strict ascii yay..... therefore, we decode by hand to keep bytes 1:1 (here comes the actual yay) yay!
const latin1 = bytes => {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return s;
};

const DECODERS = new Map([
  ['ascii', latin1],
  ['latin1', latin1],
  ['utf-8', decodeUTF8],
  ['utf8', decodeUTF8],
]);

const charBytes = (str, mx) => {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c > mx) throw new RangeError(`U+${c.toString(16).toUpperCase()} at index ${i} is not encodable`);
    out[i] = c;
  }
  return out;
};

const ENCODERS = new Map([
  ['ascii', s => charBytes(s, 0x7F)],
  ['latin1', s => charBytes(s, 0xFF)],
  ['utf-8', encodeUTF8],
  ['utf8', encodeUTF8],
]);

const resolveCodec = (table, method, enc) => {
  if (typeof enc === 'function') return enc;
  if (typeof enc?.[method] === 'function') return b => enc[method](b);
  const fn = table.get(enc);
  if (!fn) throw new TypeError(`unknown encoding: ${String(enc)}`);
  return fn;
};

const resolveDecoder = enc => resolveCodec(DECODERS, 'decode', enc);
const resolveEncoder = enc => resolveCodec(ENCODERS, 'encode', enc);

export { resolveDecoder, resolveEncoder };