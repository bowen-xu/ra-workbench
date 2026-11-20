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
import type {NativeHostError as WireHostError} from './diagnostics.wire.mts';
import type {SafeDatabaseError} from './safe-database-error.mts';
import type {EvidenceWriteDiagnostic} from '../literature-claims/error.mts';
import type {ConceptFailure} from '../literature-concepts/failure.mts';
import type {ReadingUnitFailure} from '../literature-reading-units/failure.mts';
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
/** Wire observations are readonly; these fields retain the original encode-only runtime owners. */
type OwnedDiagnostic<T> = {-readonly [Key in keyof T]: T[Key]};
interface RuntimeDiagnosticOwners {
  evidenceWrite: EvidenceWriteDiagnostic;
  derivedView: OwnedDiagnostic<StorageMutationDiagnostic>;
  relations: OwnedDiagnostic<StorageMutationDiagnostic>;
  conceptIdentity: OwnedDiagnostic<StorageMutationDiagnostic>;
  conceptAlgorithm: OwnedDiagnostic<StorageMutationDiagnostic<StorageMutationOutcome>>;
  evidenceMatrix: OwnedDiagnostic<StorageMutationDiagnostic>;
  concepts: ConceptFailure;
  readingUnits: ReadingUnitFailure;
  paperConfirmation: OwnedDiagnostic<StorageMutationDiagnostic>;
}
type DiagnosticFields = {
  -readonly [Key in Exclude<keyof WireHostError, 'code' | 'message' | 'pluginId'>]:
    Key extends keyof RuntimeDiagnosticOwners ? RuntimeDiagnosticOwners[Key] | null : WireHostError[Key]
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
/** Original NativeHostError derives Serialize, never Deserialize. Keep this boundary encode-only. */
function nativeHostErrorValue(value: unknown): JsonValue {
    if (!(value instanceof NativeHostError)) throw new TypeError('expected the original NativeHostError owner');
    const output = {...value.toJSON()};
    if (value.dataError !== null) output.dataError = writeShape(PluginDataErrorSerde.shape, value.dataError);
    for (const key of ['saveDatabaseError', 'saveRollbackError', 'queryDatabaseError', 'queryRollbackError', 'bootstrapRollbackError', 'annotationRollbackError', 'mutationRollbackError', 'duplicateDatabaseError'] as const) {
      const diagnostic = value[key]; if (diagnostic !== null) output[key] = writeShape(SafeDatabaseErrorSerde.shape, diagnostic);
    }
    // Preserve the public DTO's number fields; only this typed Serialize
    // boundary tags the two original i32 fields for the shared JSON codec.
    for (const key of ['exitCode', 'signal'] as const) {
      const field = value[key]; if (field === null) continue;
      if (typeof field !== 'number' || !Number.isInteger(field) || field < -2147483648 || field > 2147483647) throw new TypeError(`invalid native diagnostic ${key}`);
      output[key] = BigInt(field);
    }
    // These fields instantiate this file's original generic diagnostic. Its
    // Option fields use skip_serializing_if; nested domain errors keep their
    // existing public producers through wire(), including their bigint values.
    for (const key of ['derivedView', 'relations', 'conceptIdentity', 'conceptAlgorithm', 'paperConfirmation'] as const) {
      const diagnostic = value[key]; if (diagnostic === null) continue;
      if (diagnostic.revision !== null && (typeof diagnostic.revision !== 'bigint' || diagnostic.revision < -9223372036854775808n || diagnostic.revision > 9223372036854775807n)) throw new TypeError(`invalid native diagnostic ${key}.revision`);
      output[key] = {phase: diagnostic.phase, outcome: wire(diagnostic.outcome),
        ...(diagnostic.objectId === null ? {} : {objectId: diagnostic.objectId}),
        ...(diagnostic.revision === null ? {} : {revision: diagnostic.revision}),
        ...(diagnostic.databaseError === null ? {} : {databaseError: writeShape(SafeDatabaseErrorSerde.shape, diagnostic.databaseError)}),
        ...(diagnostic.rollbackError === null ? {} : {rollbackError: writeShape(SafeDatabaseErrorSerde.shape, diagnostic.rollbackError)})};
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
