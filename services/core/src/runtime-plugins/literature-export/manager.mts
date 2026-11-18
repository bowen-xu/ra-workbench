// Original manager.rs. Clones share the same two atomic flags and original operation order.
import {ResearchExportError} from './index.mts';
export class ResearchExportManager {
  constructor(private readonly flags = new Int32Array(new SharedArrayBuffer(2 * Int32Array.BYTES_PER_ELEMENT))) {}
  clone(): ResearchExportManager {return new ResearchExportManager(this.flags);}
  begin(): void {if (Atomics.compareExchange(this.flags, 0, 0, 1) !== 0) throw new ResearchExportError('Busy'); Atomics.store(this.flags, 1, 0);}
  finish(): void {Atomics.store(this.flags, 1, 0); Atomics.store(this.flags, 0, 0);}
  cancel(): boolean {if (Atomics.load(this.flags, 0) === 0) return false; Atomics.store(this.flags, 1, 1); return true;}
  checkCancelled(): void {if (Atomics.load(this.flags, 1) !== 0) throw new ResearchExportError('Cancelled');}
}
