import { UnexpectedEOFError } from './error.js';
import { resolveDecoder, resolveEncoder } from './strencode.js';

const TYPES = {
  u8: { size: 1, get: 'getUint8', set: 'setUint8', min: 0, max: 0xFF },
  i8: { size: 1, get: 'getInt8', set: 'setInt8', min: -0x80, max: 0x7F },
  u16: { size: 2, get: 'getUint16', set: 'setUint16', min: 0, max: 0xFFFF },
  i16: { size: 2, get: 'getInt16', set: 'setInt16', min: -0x8000, max: 0x7FFF },
  u32: { size: 4, get: 'getUint32', set: 'setUint32', min: 0, max: 0xFFFFFFFF },
  i32: { size: 4, get: 'getInt32', set: 'setInt32', min: -0x80000000, max: 0x7FFFFFFF },
  f32: { size: 4, get: 'getFloat32', set: 'setFloat32' },
};

class Ranges {
  list = [];

  add(start, end) {
    if (end <= start) return;
    const list = this.list;
    let [ lo, hi ] = [ 0, list.length ];
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid][1] < start) lo = mid + 1;
      else hi = mid;
    }
    let j = lo;
    while (j < list.length && list[j][0] <= end) {
      start = Math.min(start, list[j][0]);
      end = Math.max(end, list[j][1]);
      j++;
    }
    list.splice(lo, j - lo, [start, end]);
  }
}

class Coverage {
  data = new Ranges(); pad = new Ranges();
  mark(start, n, type = 'data') {(type === 'pad' ? this.pad : this.data).add(start, start + n)}
  gaps(size) {
    const all = [...this.data.list, ...this.pad.list].sort((a, b) => a[0] - b[0]);
    const out = [];
    let cursor = 0;
    for (const [s, e] of all) {
      if (s >= size) break;
      if (s > cursor) out.push([cursor, s]);
      cursor = Math.max(cursor, e);
    }
    if (cursor < size) out.push([cursor, size]);
    return out;
  }
}

class BinaryReader {
  #view; #pos = 0;
  static #at = class {constructor(reader) { this.reader = reader; }};
  constructor(buf, base = 0, tracker = null) {
    this.buf = buf;
    this.base = base;
    this.tracker = tracker;
    this.#view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    this.at = new BinaryReader.#at(this);
  }

  get pos() { return this.#pos; }
  set pos(n) { this.seek(n); }
  get length() { return this.buf.length; }
  get remaining() { return this.buf.length - this.#pos; }
  get eof() { return this.#pos >= this.buf.length; }

  #claim(off, n, type) {
    if (!(off >= 0 && n >= 0 && off + n <= this.buf.length)) throw new UnexpectedEOFError(`${n} bytes at ${off} out of bounds (length ${this.length}, base ${this.base}, pos ${this.#pos})`);
    this.tracker?.mark(this.base + off, n, type);
  }

  seek(n) {
    if (!(Number.isInteger(n) && n >= 0 && n <= this.buf.length)) throw new UnexpectedEOFError(`seek to ${n} out of bounds (length ${this.length}, base ${this.base})`);
    this.#pos = n;
    return this;
  }

  skip(n) {
    this.#claim(this.#pos, n, 'pad');
    this.#pos += n;
    return this;
  }

  align(n) {
    const to = Math.ceil(this.#pos / n) * n;
    this.#claim(this.#pos, to - this.#pos, 'pad');
    this.#pos = to;
    return this;
  }

  bytes(n) {
    this.#claim(this.#pos, n);
    const out = this.buf.subarray(this.#pos, this.#pos + n);
    this.#pos += n;
    return out;
  }

  cstring(encoding = 'ascii') {
    const decode = resolveDecoder(encoding);
    const end = this.buf.indexOf(0, this.#pos);
    if (end < 0) throw new UnexpectedEOFError(`unterminated string at ${this.#pos} (base ${this.base})`);
    const raw = this.buf.subarray(this.#pos, end);
    this.#claim(this.#pos, end + 1 - this.#pos);
    this.#pos = end + 1;
    return decode(raw);
  }

  sub(offset, length) {
    if (!(offset >= 0 && length >= 0 && offset + length <= this.buf.length)) throw new UnexpectedEOFError(`sub(${offset}, ${length}) out of bounds (length ${this.length}, base ${this.base})`);
    return new BinaryReader(this.buf.subarray(offset, offset + length), this.base + offset, this.tracker);
  }

  static { // love how you can just do this now
    for (const [name, { size, get }] of Object.entries(TYPES)) {
      Object.defineProperty(this.prototype, name, {
        value() {
          this.#claim(this.#pos, size);
          const v = this.#view[get](this.#pos, true);
          this.#pos += size;
          return v;
        },
      });
      Object.defineProperty(this.#at.prototype, name, {
        value(offset) {
          const r = this.reader;
          r.#claim(offset, size);
          return r.#view[get](offset, true);
        },
      });
    }
  }
}

class BinaryWriter {
  #buf; #view;
  #pos = 0; #len = 0;
  static #at = class {constructor(writer) { this.writer = writer; }}; // filled w/ methods later
  constructor(capacity = 0x100) {
    this.#buf = new Uint8Array(capacity);
    this.#view = new DataView(this.#buf.buffer);
    this.at = new BinaryWriter.#at(this);
  }

  get pos() { return this.#pos; }
  set pos(n) {
    if (!(Number.isInteger(n) && n >= 0 && n <= this.#len)) throw new RangeError(`pos ${n} out of bounds (length ${this.#len})`);
    this.#pos = n;
  }
  get length() { return this.#len; }

  #reserve(n) {
    const end = this.#pos + n;
    if (end <= this.#buf.length) return;
    const next = new Uint8Array(Math.max(end, this.#buf.length * 2));
    next.set(this.#buf.subarray(0, this.#len));
    this.#buf = next;
    this.#view = new DataView(next.buffer);
  }

  #advance(n) {
    this.#pos += n;
    if (this.#pos > this.#len) this.#len = this.#pos;
  }

  bytes(b) {
    this.#reserve(b.length);
    this.#buf.set(b, this.#pos);
    this.#advance(b.length);
    return this;
  }
  align(n, fill = 0) {
    const pad = (n - (this.#pos % n)) % n;
    this.#reserve(pad);
    this.#buf.fill(fill, this.#pos, this.#pos + pad);
    this.#advance(pad);
    return this;
  }

  cstring(str, encoding = 'ascii') {
    const raw = resolveEncoder(encoding)(str);
    if (raw.includes(0)) throw new RangeError(`string contains NUL (pos ${this.#pos})`);
    return this.bytes(raw).u8(0);
  }

  reserveU32() {
    const offset = this.#pos;
    this.u32(0);
    return offset;
  }

  patchU32(offset, value) {return this.at.u32(offset, value)}
  finish() {return this.#buf.slice(0, this.#len)}
  static #checkRange(name, value, min, max, pos) {
    if (!(Number.isInteger(value) && value >= min && value <= max)) throw new RangeError(`${name} value ${value} out of range [${min}, ${max}] (pos ${pos})`);
  }

  static {
    for (const [name, { size, set, min, max }] of Object.entries(TYPES)) { // heres the part where we actually fill .at
      const ranged = min !== undefined;
      Object.defineProperty(this.prototype, name, {
        value(v) {
          if (ranged) BinaryWriter.#checkRange(name, v, min, max, this.#pos);
          this.#reserve(size);
          this.#view[set](this.#pos, v, true);
          this.#advance(size);
          return this;
        },
      });
      Object.defineProperty(this.#at.prototype, name, {
        value(offset, v) {
          const w = this.writer;
          if (ranged) BinaryWriter.#checkRange(name, v, min, max, offset);
          if (!(Number.isInteger(offset) && offset >= 0 && offset + size <= w.#len)) {
            throw new RangeError(`patch of ${size} bytes at ${offset} out of bounds (length ${w.#len})`);
          }
          w.#view[set](offset, v, true);
          return w;
        },
      });
    }
  }
}

export { BinaryReader, BinaryWriter, Coverage };