// Original core/runtime_plugins/native/diagnostics.rs, Workbench c54f796.
import {SafeDatabaseErrorSerde} from './safe-database-error.wire.mts';
import {writeShape, type Shape} from '@research-assistant/workbench-backend-sdk/serde';
import {PluginDataErrorSerde} from '../../data-interface/plugin-resources.wire.mts';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {ProcessError} from '../../agent/process.mts';
import {ProcessIoOperation} from '../../agent/process.mts';
import type {HbsOutcome} from '../../hbs-storage/boundary.mts';
import {NativeProfile} from './profile.mts';
import type {NativeHostError as WireHostError, SaveOutcome as WireSaveOutcome} from './diagnostics.wire.mts';
import type {SafeDatabaseError} from './safe-database-error.mts';
export type SaveOutcome = WireSaveOutcome;
export const SaveOutcome = {NotStarted: {status: 'notStarted'}, RolledBack: {status: 'rolledBack'}, Unknown: {status: 'unknown'}, Committed: (itemId: string): SaveOutcome => ({status: 'committed', itemId})} as const;
export interface StorageMutationDiagnostic<Outcome = HbsOutcome> {
  readonly phase: string; readonly outcome: Outcome; readonly objectId: string | null; readonly revision: bigint | null;
  readonly databaseError: SafeDatabaseError | null; readonly rollbackError: SafeDatabaseError | null;
}
export class NativeTerminationDiagnostic {
  private constructor(readonly operation: string, readonly kind: string, readonly rawOsError: number) {}
  static fromInitialGroupTermination(cause: ProcessError, hadCachedExit: boolean): NativeTerminationDiagnostic | null {
    if (process.platform === 'darwin' && !hadCachedExit && cause.kind === 'OperationIo' && cause.operation === ProcessIoOperation.GroupTerminate
      && cause.ioKind === 'PermissionDenied' && cause.rawOsError === 1) return new NativeTerminationDiagnostic('group_terminate', 'PermissionDenied', 1);
    return null;
  }
  toJSON(): JsonValue {return {operation: this.operation, kind: this.kind, rawOsError: BigInt(this.rawOsError)};}
}
const OPTIONAL_FIELDS = ['packageKey', 'instanceId', 'requestId', 'operationId', 'exitCode', 'signal', 'cleanupError', 'terminationError', 'dataError',
  'saveOutcome', 'saveDatabaseError', 'saveRollbackError', 'queryDatabaseError', 'currentRevision'] as const;
type DiagnosticFields = {
  -readonly [Key in Exclude<keyof WireHostError, 'code' | 'message' | 'pluginId'>]: WireHostError[Key]
};
/** All nested diagnostics retain their own original public serialization boundary. */
function wire(value: unknown): JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'bigint' || typeof value === 'number') return value;
  if (Array.isArray(value)) return value.map(wire);
  if (typeof value === 'object' && value !== null) {
    if ('toJSON' in value && typeof value.toJSON === 'function') return wire(value.toJSON());
    return Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined).map(([name, field]) => [name, wire(field)]));
  }
  throw new TypeError('invalid native diagnostic value');
}
export interface NativeHostError extends DiagnosticFields {}
export class NativeHostError extends Error {
  private constructor(public code: string, message: string, public pluginId: string) {
    super(message); this.name = 'NativeHostError'; Object.assign(this, Object.fromEntries(OPTIONAL_FIELDS.map(key => [key, null])));
  }
  static new(code: string, message: string): NativeHostError {return NativeHostError.forProfile(NativeProfile.Preview, code, message);}
  static forProfile(profile: NativeProfile, code: string, message: string): NativeHostError {return new NativeHostError(code, message, NativeProfile.pluginId(profile));}
  static forPlugin(pluginId: string, code: string, message: string): NativeHostError {return new NativeHostError(code, message, pluginId);}
  package(key: string): this {this.packageKey = key; return this;}
  addCleanup(cause: string): void {this.cleanupError = this.cleanupError === null ? cause : this.cleanupError + '; ' + cause;}
  toJSON(): Readonly<Record<string, JsonValue>> {
    const output: Record<string, JsonValue> = {code: this.code, message: this.message, pluginId: this.pluginId};
    for (const key of OPTIONAL_FIELDS) {const value = this[key]; if (value !== null) output[key] = wire(value);}
    return output;
  }
  override toString(): string {return `${this.code}: ${this.message}`;}
}
/** Original NativeHostError derives Serialize, never Deserialize. Keep this boundary encode-only. */
function nativeHostErrorValue(value: unknown): JsonValue {
    if (!(value instanceof NativeHostError)) throw new TypeError('expected the original NativeHostError owner');
    const output = {...value.toJSON()};
    if (value.dataError !== null) output.dataError = writeShape(PluginDataErrorSerde.shape, value.dataError);
    for (const key of ['saveDatabaseError', 'saveRollbackError', 'queryDatabaseError'] as const) {
      const diagnostic = value[key]; if (diagnostic !== null) output[key] = writeShape(SafeDatabaseErrorSerde.shape, diagnostic);
    }
    // Preserve the public DTO's number fields; only this typed Serialize
    // boundary tags the two original i32 fields for the shared JSON codec.
    for (const key of ['exitCode', 'signal'] as const) {
      const field = value[key]; if (field === null) continue;
      if (typeof field !== 'number' || !Number.isInteger(field) || field < -2147483648 || field > 2147483647) throw new TypeError(`invalid native diagnostic ${key}`);
      output[key] = BigInt(field);
    }
    return output;
}
export const NativeHostErrorSerde = Object.freeze({
  shape: {kind: 'custom', read() {throw new Error('native host errors are serialize-only');}, write: nativeHostErrorValue} satisfies Shape,
  encode(value: unknown): Uint8Array {return encodeJsonValue(nativeHostErrorValue(value));},
});
/** Native failures are thrown by their original finite operations in the Node adaptation. */
export type NativeResult<T> = T;
export type StorageMutationOutcome = HbsOutcome | 'statementFailed';
export const StorageMutationOutcome = {fromHbs(value: HbsOutcome): StorageMutationOutcome {return value;}};
