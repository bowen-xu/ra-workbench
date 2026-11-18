/** Original renderer packed sample and loaded-image records (MIT). */
import type {ColorSpace} from '../color.mts';
export class Samples {
  constructor(
    readonly width: number, readonly height: number, readonly bpc: number,
    readonly ncomp: number, public data: Uint8Array, readonly stride: number,
    readonly adobe: boolean, public inlineAlpha: Uint8Array | null,
  ) {}
  get(x: number, y: number, channel: number): number {
    const start = y * this.stride;
    if (this.bpc === 8) return this.data[start + x * this.ncomp + channel] ?? 0;
    if (this.bpc === 16) {const index = start + (x * this.ncomp + channel) * 2; return ((this.data[index] ?? 0) << 8) | (this.data[index + 1] ?? 0);}
    const bit = (x * this.ncomp + channel) * this.bpc, byte = this.data[start + Math.floor(bit / 8)] ?? 0;
    return (byte >> (8 - this.bpc - bit % 8)) & ((1 << this.bpc) - 1);
  }
  max(): number {return Number((1n << BigInt(this.bpc)) - 1n);}
}
export type Loaded = {kind: 'Samples'; samples: Samples} | {kind: 'Placeholder'};
export class LoadedImage {
  constructor(readonly width: number, readonly height: number, readonly isMask: boolean, readonly decodeArray: readonly number[] | null, readonly samples: Loaded, readonly cs: ColorSpace | null, readonly alpha: Uint8Array | null) {}
  bytes(): number {return (this.samples.kind === 'Samples' ? this.samples.samples.data.length : 0) + (this.alpha?.length ?? 0);}
}
