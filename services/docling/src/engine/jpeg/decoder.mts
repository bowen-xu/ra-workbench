import { Huffman, Reader } from './entropy.mts';
import { h2v1Fancy, h2v2Fancy, rangeLimit, yccTables } from './colour.mts';
import { idct } from './idct.mts';
import { JpegError, ZIGZAG, type Image } from './types.mts';

interface Component {
  id: number; h: number; v: number; tq: number;
  bw: number; bh: number; dw: number; dh: number; dct: number;
  coefs: Int16Array; samples: Uint8Array;
  dcTbl: number; acTbl: number; dcPred: number;
}
type ColorSpace = 'Gray' | 'YCbCr' | 'Rgb';

/** Original marker/scan/plane owner. No decoder library or alternate DCT is used. */
export class Decoder {
  readonly qt = Array.from({ length: 4 }, () => new Uint16Array(64));
  readonly qtPresent = [false, false, false, false];
  readonly dc = Array.from({ length: 4 }, () => new Huffman());
  readonly ac = Array.from({ length: 4 }, () => new Huffman());
  readonly comps: Component[] = [];
  width = 0;
  height = 0;
  hmax = 1;
  vmax = 1;
  mcux = 0;
  mcuy = 0;
  progressive = false;
  restartInterval = 0;
  sawJfif = false;
  adobeTransform: number | null = null;
  eobrun = 0;
  readonly minDct: number;

  constructor(readonly data: Uint8Array, scaleDenom: number) {
    switch (scaleDenom) {
      case 1: this.minDct = 8; break;
      case 2: this.minDct = 4; break;
      case 4: this.minDct = 2; break;
      case 8: this.minDct = 1; break;
      default: throw new JpegError('Unsupported', 'DCT scale');
    }
  }

  u16At(p: number): number {
    const a = this.data[p];
    const b = this.data[p + 1];
    if (a === undefined || b === undefined) throw new JpegError('Corrupt', 'truncated');
    return (a << 8) | b;
  }

  /** Walk marker segments; headerOnly stops at the first SOS. */
  run(headerOnly: boolean): void {
    let p = 0;
    while (p + 1 < this.data.length && !(this.data[p] === 0xff && this.data[p + 1] === 0xd8)) p++;
    if (p + 1 >= this.data.length) throw new JpegError('Corrupt', 'no SOI');
    p += 2;
    for (;;) {
      while (p < this.data.length && this.data[p] !== 0xff) p++;
      while (p < this.data.length && this.data[p] === 0xff) p++;
      const marker = this.data[p];
      if (marker === undefined) {
        if (this.comps.length === 0) throw new JpegError('Corrupt', 'no frame');
        return;
      }
      p++;
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (marker === 0xd9) return;
      const len = this.u16At(p);
      if (len < 2) throw new JpegError('Corrupt', 'segment length');
      if (p + len > this.data.length) throw new JpegError('Corrupt', 'truncated segment');
      const seg = this.data.subarray(p + 2, p + len);
      if (marker >= 0xc0 && marker <= 0xc2) {
        this.progressive = marker === 0xc2;
        this.frame(seg);
      } else if (marker === 0xc3 || (marker >= 0xc5 && marker <= 0xc7)
        || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
        throw new JpegError('Unsupported', 'lossless, hierarchical or arithmetic JPEG');
      } else {
        switch (marker) {
          case 0xc4: this.dht(seg); break;
          case 0xdb: this.dqt(seg); break;
          case 0xdd:
            if (seg.length < 2) throw new JpegError('Corrupt', 'DRI');
            this.restartInterval = (seg[0]! << 8) | seg[1]!;
            break;
          case 0xdc: throw new JpegError('Unsupported', 'DNL');
          case 0xe0:
            if ([0x4a, 0x46, 0x49, 0x46, 0].every((b, i) => seg[i] === b)) this.sawJfif = true;
            break;
          case 0xee:
            if (seg.length >= 12 && [0x41, 0x64, 0x6f, 0x62, 0x65].every((b, i) => seg[i] === b)) this.adobeTransform = seg[11] ?? null;
            break;
          case 0xda:
            if (headerOnly) {
              if (this.comps.length === 0) throw new JpegError('Corrupt', 'SOS before SOF');
              return;
            }
            p = this.scan(seg, p + len);
            continue;
          default: break;
        }
      }
      p += len;
    }
  }

  frame(seg: Uint8Array): void {
    if (seg.length < 6) throw new JpegError('Corrupt', 'SOF');
    if (seg[0] !== 8) throw new JpegError('Unsupported', 'sample precision other than 8');
    this.height = (seg[1]! << 8) | seg[2]!;
    this.width = (seg[3]! << 8) | seg[4]!;
    const n = seg[5]!;
    if (this.height === 0) throw new JpegError('Unsupported', 'DNL-defined height');
    if (this.width === 0 || !(n === 1 || n === 3 || n === 4)) throw new JpegError('Unsupported', 'component count');
    if (seg.length < 6 + 3 * n) throw new JpegError('Corrupt', 'SOF components');
    this.comps.length = 0;
    for (let i = 0; i < n; i++) {
      const c = seg.subarray(6 + 3 * i, 9 + 3 * i);
      const h = c[1]! >> 4;
      const v = c[1]! & 15;
      if (h < 1 || h > 4 || v < 1 || v > 4 || c[2]! > 3) throw new JpegError('Corrupt', 'sampling factors');
      this.comps.push({
        id: c[0]!, h, v, tq: c[2]!, bw: 0, bh: 0, dw: 0, dh: 0, dct: 8,
        coefs: new Int16Array(), samples: new Uint8Array(), dcTbl: 0, acTbl: 0, dcPred: 0,
      });
    }
    this.hmax = Math.max(1, ...this.comps.map(c => c.h));
    this.vmax = Math.max(1, ...this.comps.map(c => c.v));
    this.mcux = Math.ceil(this.width / (8 * this.hmax));
    this.mcuy = Math.ceil(this.height / (8 * this.vmax));
    for (const c of this.comps) {
      c.bw = this.mcux * c.h;
      c.bh = this.mcuy * c.v;
      // jpeg_calc_output_dimensions: enlarge subsampled components through IDCT
      // only while both sampling ratios remain integral.
      let ssize = this.minDct;
      while (ssize < 8 && (this.hmax * this.minDct) % (c.h * ssize * 2) === 0
        && (this.vmax * this.minDct) % (c.v * ssize * 2) === 0) ssize *= 2;
      c.dct = ssize;
      c.dw = Math.ceil(this.width * c.h * c.dct / (this.hmax * 8));
      c.dh = Math.ceil(this.height * c.v * c.dct / (this.vmax * 8));
      const blocks = c.bw * c.bh;
      if (blocks > (1 << 26)) throw new JpegError('Unsupported', 'image too large');
      if (this.progressive) c.coefs = new Int16Array(blocks * 64);
      c.samples = new Uint8Array(blocks * c.dct * c.dct);
    }
  }

  dht(segment: Uint8Array): void {
    let seg = segment;
    while (seg.length > 0) {
      if (seg.length < 17) throw new JpegError('Corrupt', 'DHT');
      const kind = seg[0]! >> 4;
      const id = seg[0]! & 15;
      if (id > 3 || kind > 1) throw new JpegError('Corrupt', 'DHT id');
      const bits = seg.slice(1, 17);
      const total = bits.reduce((sum, b) => sum + b, 0);
      if (total > 256 || seg.length < 17 + total) throw new JpegError('Corrupt', 'DHT counts');
      const table = Huffman.build(bits, seg.slice(17, 17 + total));
      if (kind === 0) this.dc[id] = table;
      else this.ac[id] = table;
      seg = seg.subarray(17 + total);
    }
  }

  dqt(segment: Uint8Array): void {
    let seg = segment;
    while (seg.length > 0) {
      const pq = seg[0]! >> 4;
      const tq = seg[0]! & 15;
      if (tq > 3 || pq > 1) throw new JpegError('Corrupt', 'DQT id');
      const n = pq === 0 ? 64 : 128;
      if (seg.length < 1 + n) throw new JpegError('Corrupt', 'DQT');
      for (let k = 0; k < 64; k++) {
        const v = pq === 0 ? seg[1 + k]! : (seg[1 + 2 * k]! << 8) | seg[2 + 2 * k]!;
        this.qt[tq]![ZIGZAG[k]!] = v;
      }
      this.qtPresent[tq] = true;
      seg = seg.subarray(1 + n);
    }
  }

  /** MCU geometry uses the coded grid, independent of requested output scale. */
  scan(seg: Uint8Array, start: number): number {
    if (this.comps.length === 0) throw new JpegError('Corrupt', 'SOS before SOF');
    const ns = seg[0];
    if (ns === undefined || ns === 0 || ns > 4 || seg.length < 1 + 2 * ns + 3) throw new JpegError('Corrupt', 'SOS');
    const inScan: number[] = [];
    for (let i = 0; i < ns; i++) {
      const cs = seg[1 + 2 * i];
      const t = seg[2 + 2 * i]!;
      const ci = this.comps.findIndex(c => c.id === cs);
      if (ci < 0) throw new JpegError('Corrupt', 'SOS component');
      this.comps[ci]!.dcTbl = Math.min(t >> 4, 3);
      this.comps[ci]!.acTbl = Math.min(t & 15, 3);
      inScan.push(ci);
    }
    const ss = seg[1 + 2 * ns]!;
    const se = seg[2 + 2 * ns]!;
    const ah = seg[3 + 2 * ns]! >> 4;
    const al = seg[3 + 2 * ns]! & 15;
    if (this.progressive) {
      if (ss > se || se > 63 || (ss === 0 && se !== 0) || (ss > 0 && ns !== 1) || al > 13) throw new JpegError('Corrupt', 'progressive scan parameters');
    } else if (ss !== 0 || se !== 63 || ah !== 0 || al !== 0) throw new JpegError('Corrupt', 'sequential scan parameters');
    for (const c of this.comps) c.dcPred = 0;
    this.eobrun = 0;
    const rd = new Reader(this.data, start);
    const c = this.comps[inScan[0]!]!;
    const mcusX = ns === 1 ? Math.ceil(this.width * c.h / (this.hmax * 8)) : this.mcux;
    const mcusY = ns === 1 ? Math.ceil(this.height * c.v / (this.vmax * 8)) : this.mcuy;
    const total = mcusX * mcusY;
    let count = 0;
    for (let my = 0; my < mcusY; my++) {
      for (let mx = 0; mx < mcusX; mx++) {
        if (this.restartInterval > 0 && count > 0 && count % this.restartInterval === 0) this.restart(rd);
        if (ns === 1) this.block(rd, inScan[0]!, mx, my, ss, se, ah, al);
        else {
          for (const ci of inScan) {
            const { h, v } = this.comps[ci]!;
            for (let by = 0; by < v; by++) {
              for (let bx = 0; bx < h; bx++) this.block(rd, ci, mx * h + bx, my * v + by, ss, se, ah, al);
            }
          }
        }
        count++;
        if (count === total) break;
      }
    }
    return rd.markerPosition();
  }

  restart(rd: Reader): void {
    let p = rd.markerPosition();
    while (p < this.data.length && this.data[p] === 0xff) p++;
    if (p < this.data.length && this.data[p]! >= 0xd0 && this.data[p]! <= 0xd7) p++;
    rd.reset();
    rd.pos = p;
    for (const c of this.comps) c.dcPred = 0;
    this.eobrun = 0;
  }

  block(rd: Reader, ci: number, bx: number, by: number, ss: number, se: number, ah: number, al: number): void {
    const c = this.comps[ci]!;
    const { bw, bh } = c;
    if (bx >= bw || by >= bh) throw new JpegError('Corrupt', 'block outside the grid');
    const bi = by * bw + bx;
    const dc = this.dc[c.dcTbl]!;
    const ac = this.ac[c.acTbl]!;
    if (!this.progressive) {
      const coef = new Int16Array(64);
      const t = rd.decode(dc);
      const diff = rd.receiveExtend(t);
      c.dcPred = (c.dcPred + diff) | 0;
      coef[0] = c.dcPred;
      let k = 1;
      while (k < 64) {
        const rs = rd.decode(ac);
        const r = rs >> 4;
        const s = rs & 15;
        if (s === 0) {
          if (r === 15) { k += 16; continue; }
          break;
        }
        k += r;
        if (k > 63) break;
        coef[ZIGZAG[k]!] = rd.receiveExtend(s);
        k++;
      }
      idct(c.dct, coef, this.qt[Math.min(c.tq, 3)]!, c.samples, bi, bw);
      return;
    }
    const coef = c.coefs.subarray(bi * 64, bi * 64 + 64);
    if (ss === 0) {
      if (ah === 0) {
        const t = rd.decode(dc);
        const diff = rd.receiveExtend(t);
        c.dcPred = (c.dcPred + diff) | 0;
        coef[0] = c.dcPred << al;
      } else if (rd.bit() === 1) coef[0] = (coef[0] ?? 0) | (1 << al);
      return;
    }
    if (ah === 0) {
      // jdphuff.c decode_mcu_AC_first.
      if (this.eobrun > 0) { this.eobrun--; return; }
      let k = ss;
      while (k <= se) {
        const rs = rd.decode(ac);
        const r = rs >> 4;
        const s = rs & 15;
        if (s !== 0) {
          k += r;
          if (k > 63) break;
          const v = rd.receiveExtend(s);
          coef[ZIGZAG[k]!] = v << al;
        } else {
          if (r !== 15) {
            this.eobrun = 1 << r;
            if (r > 0) this.eobrun += rd.bits(r);
            this.eobrun--;
            break;
          }
          k += 15;
        }
        k++;
      }
      return;
    }
    // jdphuff.c decode_mcu_AC_refine.
    const p1 = (1 << al) << 16 >> 16;
    const m1 = (-1 << al) << 16 >> 16;
    let k = ss;
    if (this.eobrun === 0) {
      while (k <= se) {
        const rs = rd.decode(ac);
        let r = rs >> 4;
        let s = rs & 15;
        if (s !== 0) s = rd.bit() === 1 ? p1 : m1;
        else if (r !== 15) {
          this.eobrun = 1 << r;
          if (r > 0) this.eobrun += rd.bits(r);
          break;
        }
        for (;;) {
          const pos = ZIGZAG[k]!;
          const value = coef[pos]!;
          if (value !== 0) {
            if (rd.bit() === 1 && (value & p1) === 0) coef[pos] = value + (value >= 0 ? p1 : m1);
          } else {
            r--;
            if (r < 0) break;
          }
          k++;
          if (k > se) break;
        }
        if (s !== 0 && k <= se) coef[ZIGZAG[k]!] = s;
        k++;
      }
    }
    if (this.eobrun > 0) {
      while (k <= se) {
        const pos = ZIGZAG[k]!;
        const value = coef[pos]!;
        if (value !== 0 && rd.bit() === 1 && (value & p1) === 0) coef[pos] = value + (value >= 0 ? p1 : m1);
        k++;
      }
      this.eobrun--;
    }
  }

  /** Reconstruct progressive planes, upsample, then perform the original colour conversion. */
  finish(colorTransform: boolean): Image {
    if (this.comps.length === 0) throw new JpegError('Corrupt', 'no frame');
    for (const c of this.comps) {
      if (!this.qtPresent[Math.min(c.tq, 3)]) throw new JpegError('Corrupt', 'missing quantization table');
    }
    if (this.progressive) {
      for (const c of this.comps) {
        const q = this.qt[Math.min(c.tq, 3)]!;
        const bw = c.bw;
        for (let bi = 0; bi < c.bw * c.bh; bi++) {
          const coef = c.coefs.slice(bi * 64, bi * 64 + 64);
          idct(c.dct, coef, q, c.samples, bi, bw);
        }
        c.coefs = new Int16Array();
      }
    }
    const w = Math.ceil(this.width * this.minDct / 8);
    const h = Math.ceil(this.height * this.minDct / 8);
    const planes = this.comps.map(c => this.upsample(c, w, h));
    const n = this.comps.length;
    const space = this.colorSpace();
    const convert = n === 3 && space === 'YCbCr' && (colorTransform || this.adobeTransform !== null);
    const out = new Uint8Array(w * h * n);
    const p0 = planes[0]!, p1 = planes[1]!, p2 = planes[2]!, p3 = planes[3]!;
    if (n === 1) out.set(p0.subarray(0, w * h));
    else if (n === 4) {
      const ycck = this.adobeTransform === 2;
      const t = yccTables();
      for (let i = 0; i < w * h; i++) {
        if (ycck) {
          const y = p0[i]!, cb = p1[i]!, cr = p2[i]!;
          out[4 * i] = rangeLimit(255 - (y + t.crR[cr]!));
          out[4 * i + 1] = rangeLimit(255 - (y + ((t.cbG[cb]! + t.crG[cr]!) >> 16)));
          out[4 * i + 2] = rangeLimit(255 - (y + t.cbB[cb]!));
        } else {
          out[4 * i] = p0[i]!;
          out[4 * i + 1] = p1[i]!;
          out[4 * i + 2] = p2[i]!;
        }
        out[4 * i + 3] = p3[i]!;
      }
    } else if (convert) {
      const t = yccTables();
      for (let i = 0; i < w * h; i++) {
        const y = p0[i]!, cb = p1[i]!, cr = p2[i]!;
        out[3 * i] = rangeLimit(y + t.crR[cr]!);
        out[3 * i + 1] = rangeLimit(y + ((t.cbG[cb]! + t.crG[cr]!) >> 16));
        out[3 * i + 2] = rangeLimit(y + t.cbB[cb]!);
      }
    } else {
      for (let i = 0; i < w * h; i++) {
        out[3 * i] = p0[i]!;
        out[3 * i + 1] = p1[i]!;
        out[3 * i + 2] = p2[i]!;
      }
    }
    return { width: w, height: h, channels: n, data: out, adobeInverted: n === 4 && this.adobeTransform !== null };
  }

  colorSpace(): ColorSpace {
    if (this.comps.length === 1) return 'Gray';
    if (this.sawJfif) return 'YCbCr';
    if (this.adobeTransform !== null) return this.adobeTransform === 0 ? 'Rgb' : 'YCbCr';
    const ids = [this.comps[0]!.id, this.comps[1]!.id, this.comps[2]!.id];
    return ids[0] === 0x52 && ids[1] === 0x47 && ids[2] === 0x42 ? 'Rgb' : 'YCbCr';
  }

  /** jinit_upsampler's exact integral ratios, triangle filters and edge rules. */
  upsample(c: Component, w: number, h: number): Uint8Array {
    const stride = c.bw * c.dct;
    const { dw, dh } = c;
    const row = (r: number): Uint8Array => {
      const index = Math.min(r, Math.max(dh - 1, 0));
      return c.samples.subarray(index * stride, index * stride + dw);
    };
    const hIn = Math.floor(c.h * c.dct / this.minDct);
    const vIn = Math.floor(c.v * c.dct / this.minDct);
    const hOut = this.hmax;
    const vOut = this.vmax;
    const doFancy = this.minDct > 1;
    const out = new Uint8Array(w * h);
    const replicate = (hExp: number, vExp: number): void => {
      for (let y = 0; y < h; y++) {
        const src = row(Math.floor(y / vExp));
        for (let x = 0; x < w; x++) out[y * w + x] = src[Math.min(Math.floor(x / hExp), dw - 1)] ?? 0;
      }
    };
    if (hIn === hOut && vIn === vOut) {
      for (let y = 0; y < h; y++) out.set(row(y).subarray(0, w), y * w);
    } else if (hIn * 2 === hOut && vIn === vOut) {
      if (doFancy && dw > 2) {
        const line = new Uint8Array(dw * 2);
        for (let y = 0; y < h; y++) {
          h2v1Fancy(row(y), line);
          out.set(line.subarray(0, w), y * w);
        }
      } else replicate(2, 1);
    } else if (hIn === hOut && vIn * 2 === vOut && doFancy) {
      for (let r = 0; r < dh; r++) {
        for (let v = 0; v < 2; v++) {
          const y = 2 * r + v;
          if (y >= h) break;
          const near = row(r);
          const far = v === 0 ? row(Math.max(r - 1, 0)) : row(r + 1);
          const bias = v === 0 ? 1 : 2;
          for (let x = 0; x < w; x++) out[y * w + x] = (3 * (near[x] ?? 0) + (far[x] ?? 0) + bias) >> 2;
        }
      }
    } else if (hIn * 2 === hOut && vIn * 2 === vOut) {
      if (doFancy && dw > 2) {
        const line = new Uint8Array(dw * 2);
        for (let r = 0; r < dh; r++) {
          for (let v = 0; v < 2; v++) {
            const y = 2 * r + v;
            if (y >= h) break;
            const near = row(r);
            const far = v === 0 ? row(Math.max(r - 1, 0)) : row(r + 1);
            h2v2Fancy(near, far, line);
            out.set(line.subarray(0, w), y * w);
          }
        }
      } else replicate(2, 2);
    } else if (hIn > 0 && vIn > 0 && hOut % hIn === 0 && vOut % vIn === 0) {
      replicate(hOut / hIn, vOut / vIn);
    } else {
      // Original JERR_FRACT_SAMPLE_NOTIMPL branch leaves this plane black.
    }
    return out;
  }
}
