// Original literature_browser_capture/failure.rs; diagnostics never serialize private SQL text.
import type {CaptureRejectionV1} from '@research-assistant/workbench-backend-sdk/browser-capture';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {PluginDataError} from '../../data-interface/plugin-resources.mts';
import {StorageError} from '../../storage/error.mts';
import {NativeHostError} from '../native/diagnostics.mts';
import {NativeProfile} from '../native/profile.mts';
import {SafeDatabaseError} from '../native/safe-database-error.mts';
import {SaveOutcome} from '../literature-catalog/save.mts';
type Kind = 'InvalidInput' | 'Conflict' | 'NotFound' | 'Unsupported' | 'Storage' | 'Unknown' | 'Database' | 'Data' | 'Native' | 'Technical';
const MESSAGES = {InvalidInput: 'Invalid browser capture request', Conflict: 'Capture identity already contains different data', NotFound: 'Capture session or active parent item was not found', Unsupported: 'This connector capability is not supported', Storage: 'Browser capture could not be stored'} as const;
export class CaptureFailure extends Error {
  constructor(readonly kind: Kind, readonly original: CaptureFailure | SafeDatabaseError | PluginDataError | NativeHostError | string | null = null, readonly rollback: SafeDatabaseError | null = null) {
    const message = kind in MESSAGES ? MESSAGES[kind as keyof typeof MESSAGES] : kind === 'Unknown' ? `Browser capture outcome is unknown; ${original}` : kind === 'Native' ? String(original) : `Browser capture could not be stored; ${original}`;
    super(message); this.name = 'CaptureFailure';
  }
  static rejection(reason: CaptureRejectionV1): CaptureFailure {return new CaptureFailure(reason === 'invalidInput' ? 'InvalidInput' : 'Unsupported');}
  static from(cause: unknown): CaptureFailure {
    if (cause instanceof CaptureFailure) return cause;
    if (cause instanceof NativeHostError) return new CaptureFailure('Native', cause);
    if (cause instanceof PluginDataError) return new CaptureFailure('Data', cause);
    if (cause instanceof StorageError) return new CaptureFailure('Storage');
    return new CaptureFailure('Database', SafeDatabaseError.sql('browser-capture', cause));
  }
  code(): string {switch (this.kind) {case 'InvalidInput': return 'invalid_input'; case 'Conflict': return 'capture_conflict'; case 'NotFound': return 'not_found'; case 'Unsupported': return 'unsupported'; case 'Native': return (this.original as NativeHostError).code; default: return 'storage_error';}}
  status(): number {return {invalid_input: 400, capture_conflict: 409, not_found: 404, unsupported: 501}[this.code()] ?? 500;}
  response(): JsonValue {
    const fields: Record<string, JsonValue> = {error: this.code(), message: this.message};
    if (this.kind === 'Native') {
      const error = this.original as NativeHostError, safe = error.toJSON();
      for (const key of ['packageKey', 'instanceId', 'requestId', 'exitCode'] as const) if (error[key] !== null) {const value = safe[key]; if (value !== undefined) fields[key] = value;}
      for (const [source, target] of [['dataError', 'data'], ['saveOutcome', 'saveOutcome'], ['saveDatabaseError', 'database'], ['saveRollbackError', 'rollback']] as const) if (error[source] !== null) {const value = safe[source]; if (value !== undefined) fields[target] = value;}
    }
    return fields;
  }
  intoNative(): NativeHostError {
    if (this.kind === 'Native') return this.original as NativeHostError;
    if (this.kind === 'Unknown') {
      const error = (this.original as CaptureFailure).intoNative(); error.saveOutcome = SaveOutcome.Unknown;
      error.message = '采集结果尚未确认，需按存储恢复流程核对原会话回执。' + error.message;
      if (this.rollback !== null) error.message += `；rollback=${this.rollback}`;
      error.saveRollbackError = this.rollback; return error;
    }
    const error = NativeHostError.forProfile(NativeProfile.NoteTraceDecision, this.code(), this.message);
    if (this.kind === 'Data') error.dataError = this.original as PluginDataError;
    if (this.kind === 'Database') error.saveDatabaseError = this.original as SafeDatabaseError;
    return error;
  }
  override toString(): string {return this.message;}
}
