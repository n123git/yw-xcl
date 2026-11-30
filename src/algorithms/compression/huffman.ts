import { BinaryReader } from '../../binary.js';
import { CustomError, FormatMismatch, UnexpectedEOFError } from '../../error.js';

export class HuffmanLayoutError extends CustomError {}

class MSBBitReader {
  #data: Uint8Array;
  #pos = 0;
  #word = 0;
  #bits = 0;

  constructor(data: Uint8Array) {
    this.#data = data;
  }

  readBit(): number {
    if (this.#bits === 0) {
      if (this.#pos + 4 > this.#data.length) throw new UnexpectedEOFError('Huffman bitstream ended before the output was complete');
      this.#word = (
        this.#data[this.#pos] |
        (this.#data[this.#pos + 1] << 8) |
        (this.#data[this.#pos + 2] << 16) |
        (this.#data[this.#pos + 3] << 24)
      ) >>> 0;
      this.#pos += 4;
      this.#bits = 32;
    }

    const bit = (this.#word >>> 31) & 1;
    this.#word = (this.#word << 1) >>> 0;
    this.#bits--;
    return bit;
  }
}

class MSBBitWriter {
  #words: number[] = [];
  #word = 0;
  #bits = 0;

  writeBit(bit: number): void {
    this.#word = ((this.#word << 1) | bit) >>> 0;
    if (++this.#bits === 32) {
      this.#words.push(this.#word);
      this.#word = 0;
      this.#bits = 0;
    }
  }

  finish(): Uint8Array {
    if (this.#bits > 0) this.#words.push((this.#word << (32 - this.#bits)) >>> 0);
    const out = new Uint8Array(this.#words.length * 4);
    const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
    for (let i = 0; i < this.#words.length; i++) view.setUint32(i * 4, this.#words[i], true);
    return out;
  }
}

interface HuffmanTreeHeader {
  treeSize: number;
  treeRoot: number;
  tree: Uint8Array;
}

const readTree = (src: Uint8Array): HuffmanTreeHeader & { bits: MSBBitReader } => {
  const reader = new BinaryReader(src);
  const treeSize = reader.u8();
  const treeRoot = reader.u8();
  const tree = reader.bytes(treeSize * 2);
  return { treeSize, treeRoot, tree, bits: new MSBBitReader(reader.bytes(reader.remaining)) };
};

const decodeSymbol = (header: HuffmanTreeHeader, bits: MSBBitReader, maxSymbol: number): number => {
  const { tree, treeSize, treeRoot } = header;
  let pair = 0;
  let flags = treeRoot;

  for (let depth = 0; depth <= treeSize; depth++) {
    const bit = bits.readBit();
    const offset = pair * 2 + bit;
    if (offset >= tree.length) throw new FormatMismatch(`Huffman tree pair ${pair} is out of bounds`);

    const value = tree[offset];
    const isLeaf = (flags & (bit === 0 ? 0x80 : 0x40)) !== 0;
    if (isLeaf) {
      if (value > maxSymbol) throw new FormatMismatch(`Huffman leaf symbol ${value} exceeds ${maxSymbol}`);
      return value;
    }

    pair = pair + 1 + (value & 0x3F);
    flags = value;
    if (pair >= treeSize) throw new FormatMismatch(`Huffman child pair ${pair} is out of bounds (tree size ${treeSize})`);
  }

  throw new FormatMismatch('Huffman tree is cyclic or too deep');
};

export const decompressHuffman4 = (src: Uint8Array, size: number): Uint8Array => {
  const header = readTree(src);
  const out = new Uint8Array(size);

  for (let i = 0; i < size; i++) {
    const low = decodeSymbol(header, header.bits, 0x0F);
    const high = decodeSymbol(header, header.bits, 0x0F);
    out[i] = low | (high << 4);
  }

  return out;
};

export const decompressHuffman8 = (src: Uint8Array, size: number): Uint8Array => {
  const header = readTree(src);
  const out = new Uint8Array(size);

  for (let i = 0; i < size; i++) out[i] = decodeSymbol(header, header.bits, 0xFF);
  return out;
};

interface HuffmanLeaf {
  leaf: true;
  symbol: number;
}

interface HuffmanPair {
  leaf: false;
  left: HuffmanNode;
  right: HuffmanNode;
}

type HuffmanNode = HuffmanLeaf | HuffmanPair;

interface Weighted {
  node: HuffmanNode;
  weight: number;
}

const buildTree = (counts: number[]): HuffmanPair | undefined => {
  const list: Weighted[] = [];
  for (let symbol = 0; symbol < counts.length; symbol++) if (counts[symbol] > 0) list.push({ node: { leaf: true, symbol }, weight: counts[symbol] });
  if (list.length === 0) return undefined;
  if (list.length === 1) list.push({ ...list[0] });

  const lightest = (skip: number): number => {
    let best = -1;
    for (let i = 0; i < list.length; i++) if (i !== skip && (best === -1 || list[i].weight < list[best].weight)) best = i;
    return best;
  };

  while (list.length > 1) {
    const a = lightest(-1);
    const b = lightest(a);
    const left = list[a];
    const right = list[b];
    list.splice(Math.max(a, b), 1);
    list.splice(Math.min(a, b), 1);
    list.push({ node: { leaf: false, left: left.node, right: right.node }, weight: left.weight + right.weight });
  }

  const root = list[0].node;
  if (root.leaf) throw new Error('Huffman root is not a pair');
  return root;
};

const bfsOrder = (root: HuffmanPair): HuffmanPair[] => {
  const order: HuffmanPair[] = [root];
  for (let k = 0; k < order.length; k++)
    for (const child of [order[k].left, order[k].right]) if (!child.leaf) order.push(child);
  return order;
};

const MAX_PAIR_OFFSET = 0x3F;
const BFS_INTERNAL_LIMIT = 65;

const scheduledOrder = (root: HuffmanPair): HuffmanPair[] => {
  const sizes = new Map<HuffmanPair, number>();
  const subtreeSize = (node: HuffmanPair): number => {
    const cached = sizes.get(node);
    if (cached !== undefined) return cached;
    let size = 1;
    for (const child of [node.left, node.right]) if (!child.leaf) size += subtreeSize(child);
    sizes.set(node, size);
    return size;
  };

  const order: HuffmanPair[] = [root];
  const frontier: { node: HuffmanPair; deadline: number }[] = [];
  const expand = (node: HuffmanPair, pair: number): void => {
    for (const child of [node.left, node.right]) if (!child.leaf) frontier.push({ node: child, deadline: pair + MAX_PAIR_OFFSET + 1 });
  };

  expand(root, 0);
  let next = 1;

  while (frontier.length > 0) {
    const deadlines = frontier.map(entry => entry.deadline).sort((a, b) => a - b);

    let candidate = -1;
    for (let i = frontier.length - 1; i >= 0; i--) {
      const end = next + subtreeSize(frontier[i].node);
      if (deadlines.every((deadline, k) => end + k <= deadline)) {
        candidate = i;
        break;
      }
    }

    if (candidate !== -1) {
      const [entry] = frontier.splice(candidate, 1);
      const block = bfsOrder(entry.node);
      order.push(...block);
      next += block.length;
      continue;
    }

    let urgent = 0;
    for (let i = 1; i < frontier.length; i++) {
      const entry = frontier[i];
      const best = frontier[urgent];
      if (entry.deadline < best.deadline || (entry.deadline === best.deadline && subtreeSize(entry.node) > subtreeSize(best.node))) urgent = i;
    }

    const [entry] = frontier.splice(urgent, 1);
    order.push(entry.node);
    expand(entry.node, next);
    next++;
  }

  return order;
};

const serializeTree = (order: HuffmanPair[]): HuffmanTreeHeader => {
  const [root] = order;
  const indexOf = new Map<HuffmanPair, number>(order.map((node, index): [HuffmanPair, number] => [node, index]));

  const flagsOf = (node: HuffmanPair): number => (node.left.leaf ? 0x80 : 0) | (node.right.leaf ? 0x40 : 0);
  const value = (child: HuffmanNode, parentIndex: number): number => {
    if (child.leaf) return child.symbol;
    const offset = indexOf.get(child)! - parentIndex - 1;
    if (offset > MAX_PAIR_OFFSET) throw new HuffmanLayoutError(`Huffman tree offset ${offset} does not fit in 6 bits`);
    return flagsOf(child) | offset;
  };

  const pairCount = order.length % 2 === 0 ? order.length + 1 : order.length;
  const tree = new Uint8Array(pairCount * 2);
  for (let k = 0; k < order.length; k++) {
    tree[k * 2] = value(order[k].left, k);
    tree[k * 2 + 1] = value(order[k].right, k);
  }

  return { treeSize: pairCount, treeRoot: flagsOf(root), tree };
};

const collectCodes = (node: HuffmanNode, prefix: number[], codes: Map<number, number[]>): void => {
  if (node.leaf) {
    codes.set(node.symbol, prefix);
    return;
  }
  collectCodes(node.left, [...prefix, 0], codes);
  collectCodes(node.right, [...prefix, 1], codes);
};

const encodeHuffman = (root: HuffmanPair, write: (bits: MSBBitWriter, codes: Map<number, number[]>) => void): Uint8Array => {
  const order = bfsOrder(root);
  const header = serializeTree(order.length <= BFS_INTERNAL_LIMIT ? order : scheduledOrder(root));
  const codes = new Map<number, number[]>();
  collectCodes(root, [], codes);

  const bits = new MSBBitWriter();
  write(bits, codes);

  const stream = bits.finish();
  const out = new Uint8Array(2 + header.tree.length + stream.length);
  out[0] = header.treeSize;
  out[1] = header.treeRoot;
  out.set(header.tree, 2);
  out.set(stream, 2 + header.tree.length);
  return out;
};

export const compressHuffman4 = (data: Uint8Array): Uint8Array => {
  const counts = new Array<number>(16).fill(0);
  for (const byte of data) {
    counts[byte & 0x0F]++;
    counts[byte >> 4]++;
  }

  const root = buildTree(counts);
  if (root === undefined) return new Uint8Array([0, 0]);
  return encodeHuffman(root, (bits, codes) => {
    for (const byte of data) {
      for (const bit of codes.get(byte & 0x0F)!) bits.writeBit(bit);
      for (const bit of codes.get(byte >> 4)!) bits.writeBit(bit);
    }
  });
};

export const compressHuffman8 = (data: Uint8Array): Uint8Array => {
  const counts = new Array<number>(0x100).fill(0);
  for (const byte of data) counts[byte]++;

  const root = buildTree(counts);
  if (root === undefined) return new Uint8Array([0, 0]);
  return encodeHuffman(root, (bits, codes) => {
    for (const byte of data) for (const bit of codes.get(byte)!) bits.writeBit(bit);
  });
};
