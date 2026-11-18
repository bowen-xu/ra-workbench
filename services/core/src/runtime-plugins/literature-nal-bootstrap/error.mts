// Original nal_bootstrap/error.rs. Only safe structured diagnostics leave this owner.
import {isDeepStrictEqual} from 'node:util';
import type {PluginDataError} from '../../data-interface/plugin-resources.mts';
import type {SafeDatabaseError} from '../native/safe-database-error.mts';
import {CaptureErrorSerde} from './error.wire.mts';
export class CaptureError extends Error {
  constructor(readonly kind: 'data' | 'owner' | 'snapshotChanged' | 'shape', readonly diagnostic: PluginDataError | SafeDatabaseError | {cause: CaptureError | null} | string) {super('nal bootstrap capture failed'); this.name = 'CaptureError';}
  static changed(cause: CaptureError | null): CaptureError {return new CaptureError('snapshotChanged', {cause});}
  sameFailure(other: CaptureError): boolean {try {return isDeepStrictEqual(CaptureErrorSerde.decode(CaptureErrorSerde.encode(this.toJSON())), CaptureErrorSerde.decode(CaptureErrorSerde.encode(other.toJSON())));} catch {return false;}}
  toJSON() {return {kind: this.kind, diagnostic: this.diagnostic};}
  override toString(): string {
    if (this.kind === 'data') {const error = this.diagnostic as PluginDataError; return `${error}: ${error.safeCause}`;}
    if (this.kind === 'owner') return String(this.diagnostic);
    if (this.kind === 'snapshotChanged') {const cause = (this.diagnostic as {cause: CaptureError | null}).cause; return 'plugin_data_snapshot_changed' + (cause === null ? '' : ` / ${cause}`);}
    return `nal_bootstrap_shape: ${this.diagnostic}`;
  }
}
