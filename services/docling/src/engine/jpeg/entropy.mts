import { JpegError } from './types.mts';

/** Canonical table, as in the original Huffman::build. */
export class Huffman {
  readonly maxcode = new Int32Array(18);
  readonly valptr = new Int32Array(17);
  readonly mincode = new Int32Array(17);
  values = new Uint8Array();
  present = false;

  static build(bits: Uint8Array, values: Uint8Array): Huffman {
    const table = new Huffman();
    table.values = values.slice();
    table.present = true;
    let code = 0;
    let k = 0;
    for (let l = 1; l <= 16; l++) {
      const n = bits[l - 1] ?? 0;
      if (n === 0) table.maxcode[l] = -1;
      else {
        table.valptr[l] = k;
        table.mincode[l] = code;
        code += n;
        k += n;
        table.maxcode[l] = code - 1;
      }
      code <<= 1;
    }
    table.maxcode[17] = 0x7fffffff;
    if (k !== values.length) throw new JpegError('Corrupt', 'DHT value count');
    return table;
  }
}

/** Byte stuffing and marker ownership are the original Reader's, including
 * zero padding once a marker/EOF is reached. The accumulator is a wrapping u64. */
export class Reader {
  acc = 0n;
  nbits = 0;
  marker: number | null = null;

  constructor(readonly data: Uint8Array, public pos: number) {}

  fill(): void {
    while (this.nbits <= 56) {
      let byte: number;
      if (this.marker !== null) byte = 0;
      else if (this.data[this.pos] === undefined) {
        this.marker = 0xd9;
        byte = 0;
      } else if (this.data[this.pos] === 0xff) {
        const next = this.data[this.pos + 1] ?? 0xd9;
        if (next === 0) { this.pos += 2; byte = 0xff; }
        else if (next === 0xff) { this.pos++; continue; }
        else { this.marker = next; byte = 0; }
      } else { byte = this.data[this.pos] ?? 0; this.pos++; }
      this.acc = BigInt.asUintN(64, this.acc | (BigInt(byte) << BigInt(56 - this.nbits)));
      this.nbits += 8;
    }
  }

  bits(n: number): number {
    if (n === 0) return 0;
    if (this.nbits < n) this.fill();
    const value = Number(BigInt.asUintN(32, this.acc >> BigInt(64 - n)));
    this.acc = BigInt.asUintN(64, this.acc << BigInt(n));
    this.nbits -= n;
    return value;
  }

  bit(): number { return this.bits(1); }

  receiveExtend(s: number): number {
    if (s === 0) return 0;
    const v = this.bits(s) | 0;
    return v < (1 << (s - 1)) ? v - (1 << s) + 1 : v;
  }

  decode(h: Huffman): number {
    if (!h.present) throw new JpegError('Corrupt', 'missing Huffman table');
    let code = this.bit();
    let l = 1;
    while (code > (h.maxcode[l] ?? 0x7fffffff)) {
      code = (code << 1) | this.bit();
      l++;
      if (l > 16) return 0;
    }
    const idx = (h.valptr[l] ?? 0) + code - (h.mincode[l] ?? 0);
    return h.values[idx] ?? 0;
  }

  reset(): void { this.acc = 0n; this.nbits = 0; this.marker = null; }

  markerPosition(): number {
    if (this.marker !== null) return this.pos;
    let p = this.pos;
    while (p + 1 < this.data.length) {
      if (this.data[p] === 0xff && this.data[p + 1] !== 0 && this.data[p + 1] !== 0xff) return p;
      p++;
    }
    return this.data.length;
  }
}
