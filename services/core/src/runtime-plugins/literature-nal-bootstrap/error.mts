// Original nal_bootstrap/error.rs. Only safe structured diagnostics leave this owner.
import {isDeepStrictEqual} from 'node:util';
import {PluginDataError} from '../../data-interface/plugin-resources.mts';
import {SafeDatabaseError} from '../native/safe-database-error.mts';
import {CaptureErrorSerde} from './error.wire.mts';
import {writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
export class CaptureError extends Error {
  constructor(readonly kind: 'data' | 'owner' | 'snapshotChanged' | 'shape', readonly diagnostic: PluginDataError | SafeDatabaseError | {cause: CaptureError | null} | string) {super('nal bootstrap capture failed'); this.name = 'CaptureError';}
  static changed(cause: CaptureError | null): CaptureError {return new CaptureError('snapshotChanged', {cause});}
  clone(): CaptureError {
    const diagnostic = this.diagnostic;
    switch (this.kind) {
      case 'data': if (diagnostic instanceof PluginDataError) return new CaptureError('data', diagnostic.clone()); break;
      case 'owner': if (diagnostic instanceof SafeDatabaseError) return new CaptureError('owner', diagnostic.clone()); break;
      case 'shape': if (typeof diagnostic === 'string') return new CaptureError('shape', diagnostic); break;
      case 'snapshotChanged':
        if (typeof diagnostic === 'object' && 'cause' in diagnostic
          && (diagnostic.cause === null || diagnostic.cause instanceof CaptureError))
          return CaptureError.changed(diagnostic.cause?.clone() ?? null);
        break;
    }
    throw new TypeError('NAL_CAPTURE_ERROR_DIAGNOSTIC_INVALID');
  }
  sameFailure(other: CaptureError): boolean {try {return isDeepStrictEqual(this.toJSON(), other.toJSON());} catch {return false;}}
  toJSON(): JsonValue {return writeShape(CaptureErrorSerde.shape, {kind: this.kind, diagnostic: this.diagnostic});}
  override toString(): string {
    if (this.kind === 'data') {const error = this.diagnostic as PluginDataError; return `${error}: ${error.safeCause}`;}
    if (this.kind === 'owner') return String(this.diagnostic);
    if (this.kind === 'snapshotChanged') {const cause = (this.diagnostic as {cause: CaptureError | null}).cause; return 'plugin_data_snapshot_changed' + (cause === null ? '' : ` / ${cause}`);}
    return `nal_bootstrap_shape: ${this.diagnostic}`;
  }
}
