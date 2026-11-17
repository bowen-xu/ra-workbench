// Original core/runtime_plugins/native/diagnostics.rs, Workbench c54f796.
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {ProcessError} from '../../agent/process.mts';
import {ProcessIoOperation} from '../../agent/process.mts';
import type {HbsOutcome} from '../../hbs-storage/boundary.mts';
import {NativeProfile} from './profile.mts';
import type {NativeHostError as WireHostError} from './diagnostics.wire.mts';
import type {SafeDatabaseError} from './safe-database-error.mts';
export interface StorageMutationDiagnostic<Outcome = HbsOutcome> {
  readonly phase: string; readonly outcome: Outcome; readonly objectId: string | null; readonly revision: bigint | null;
  readonly databaseError: SafeDatabaseError | null; readonly rollbackError: SafeDatabaseError | null;
}
export class NativeTerminationDiagnostic {
  private constructor(readonly operation: string, readonly kind: string, readonly rawOsError: number) {}
  static fromInitialGroupTermination(cause: ProcessError, hadCachedExit: boolean): NativeTerminationDiagnostic | null {
    if (process.platform === 'darwin' && !hadCachedExit && cause.kind === 'OperationIo' && cause.operation === ProcessIoOperation.GroupTerminate
      && cause.errorKind === 'PermissionDenied' && cause.rawOsError === 1) return new NativeTerminationDiagnostic('group_terminate', 'PermissionDenied', 1);
    return null;
  }
  toJSON(): JsonValue {return {operation: this.operation, kind: this.kind, rawOsError: BigInt(this.rawOsError)};}
}
const OPTIONAL_FIELDS = ['packageKey', 'instanceId', 'requestId', 'operationId', 'exitCode', 'signal', 'cleanupError', 'terminationError', 'dataError',
  'saveOutcome', 'saveDatabaseError', 'saveRollbackError', 'queryOutcome', 'queryDatabaseError', 'queryRollbackError', 'queryErrorKind', 'queryExpectedRevision',
  'bootstrapOutcome', 'bootstrapProblem', 'bootstrapRollbackError', 'annotationOutcome', 'annotationProblem', 'annotationRollbackError',
  'mutationOutcome', 'mutationProblem', 'mutationRollbackError', 'duplicateSql', 'duplicateDatabaseError', 'duplicateUndo', 'duplicateMerge',
  'literatureLifecycle', 'trashCleanup', 'literatureMetadata', 'importJobs', 'evidenceWrite', 'derivedView', 'relations', 'conceptIdentity',
  'conceptAlgorithm', 'evidenceMatrix', 'referenceRecords', 'attachments', 'concepts', 'currentRevision', 'paperPreparation', 'readingUnits', 'paperConfirmation'] as const;
type DiagnosticFields = {-readonly [Key in Exclude<keyof WireHostError, 'code' | 'message' | 'pluginId'>]: WireHostError[Key]};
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
  static new(code: string, message: string): NativeHostError {return NativeHostError.forProfile(NativeProfile.WritingPreview, code, message);}
  static forProfile(profile: NativeProfile, code: string, message: string): NativeHostError {return new NativeHostError(code, message, NativeProfile.pluginId(profile));}
  package(key: string): this {this.packageKey = key; return this;}
  addCleanup(cause: string): void {this.cleanupError = this.cleanupError === null ? cause : this.cleanupError + '; ' + cause;}
  toJSON(): Readonly<Record<string, JsonValue>> {
    const output: Record<string, JsonValue> = {code: this.code, message: this.message, pluginId: this.pluginId};
    for (const key of OPTIONAL_FIELDS) {const value = this[key]; if (value !== null) output[key] = wire(value);}
    return output;
  }
  override toString(): string {return `${this.code}: ${this.message}`;}
}
/** Native failures are thrown by their original finite operations in the Node adaptation. */
export type NativeResult<T> = T;
export type StorageMutationOutcome = HbsOutcome | 'statementFailed';
export const StorageMutationOutcome = {fromHbs(value: HbsOutcome): StorageMutationOutcome {return value;}};
