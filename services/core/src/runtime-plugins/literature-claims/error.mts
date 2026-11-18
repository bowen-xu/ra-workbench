// Original literature_claims/error.rs. Private SQL causes remain private; original settled/identified/readback observations survive.
import type {EvidenceWriteInputV1, EvidenceWriteRejectionV1} from '@research-assistant/workbench-backend-sdk/evidence-write';
import type {BoundaryFailure} from '../../hbs-storage/boundary.mts';
import type {StorageError} from '../../storage/error.mts';
import {NativeHostError, type StorageMutationOutcome} from '../native/diagnostics.mts';
import {NativeProfile} from '../native/profile.mts';
import {SafeDatabaseError} from '../native/safe-database-error.mts';
export class EvidenceWriteDiagnostic {
  phase = 'validation'; outcome: StorageMutationOutcome = 'notStarted'; objectId: string | null = null; databaseError: SafeDatabaseError | null = null; rollbackError: SafeDatabaseError | null = null;
  toJSON() {return {phase: this.phase, outcome: this.outcome, ...(this.objectId === null ? {} : {objectId: this.objectId}), ...(this.databaseError === null ? {} : {databaseError: this.databaseError.toJSON()}), ...(this.rollbackError === null ? {} : {rollbackError: this.rollbackError.toJSON()})};}
}
type Kind = 'Storage' | 'Database' | 'Serialization' | 'EmptyStatement' | 'InvalidEpistemicRole' | 'InvalidStance' | 'NotFound' | 'RevisionConflict' | 'Need' | 'Technical' | 'Settled' | 'Readback' | 'Identified' | 'StatementFailure';
type Detail = StorageError | Error | string | bigint | EvidenceWriteInputV1 | NativeHostError | BoundaryFailure<ClaimsError> | {readonly id: string | null; readonly cause: ClaimsError} | ClaimsError;
export class ClaimsError extends Error {
  constructor(readonly kind: Kind, readonly detail?: Detail) {
    const message = kind === 'EmptyStatement' ? '观点内容不能为空' : kind === 'InvalidEpistemicRole' ? `不支持的认识角色：${detail}` : kind === 'InvalidStance' ? `不支持的证据关系：${detail}` : kind === 'NotFound' ? '找不到观点或原文锚点' : kind === 'RevisionConflict' ? `观点版本冲突；当前版本为 ${detail}` : kind === 'Need' ? 'evidence validation pending' : kind === 'Settled' ? 'evidence transaction settlement' : kind === 'Readback' ? 'evidence committed readback failed' : kind === 'Identified' ? 'evidence operation failed' : kind === 'StatementFailure' ? 'evidence statement failed' : kind === 'Database' ? `证据数据库操作失败：${detail}` : kind === 'Serialization' ? `证据序列化失败：${detail}` : String(detail);
    super(message); this.name = 'ClaimsError';
  }
  static rejection(reason: EvidenceWriteRejectionV1): ClaimsError {switch (reason.kind) {case 'emptyStatement': return new ClaimsError('EmptyStatement'); case 'invalidEpistemicRole': return new ClaimsError('InvalidEpistemicRole', reason.value); case 'invalidStance': return new ClaimsError('InvalidStance', reason.value);}}
  static fromEvidenceRead(cause: {readonly kind: 'Database' | 'NotFound'; readonly original?: unknown}): ClaimsError {return cause.kind === 'NotFound' ? new ClaimsError('NotFound') : new ClaimsError('Database', cause.original as Error);}
  needsRecovery(): boolean {if (this.kind === 'Settled') return (this.detail as BoundaryFailure<ClaimsError>).needsRecovery(); if (this.kind === 'Identified') return (this.detail as {cause: ClaimsError}).cause.needsRecovery(); return false;}
  native(): NativeHostError {
    let code: string, message: string;
    if (['EmptyStatement', 'InvalidEpistemicRole', 'InvalidStance'].includes(this.kind)) {code = 'invalid_input'; message = this.message;}
    else if (this.kind === 'NotFound') {code = 'not_found'; message = this.message;}
    else if (this.kind === 'RevisionConflict') {code = 'revision_conflict'; message = this.message;}
    else if (this.kind === 'Database') {code = 'storage_error'; message = `证据数据保存失败：${SafeDatabaseError.sql('execution', this.detail)}`;}
    else if (this.kind === 'Serialization') {code = 'storage_error'; message = '证据数据序列化失败';}
    else {code = 'storage_error'; message = '证据操作未完成。';}
    let error = NativeHostError.forProfile(NativeProfile.NoteTraceDecision, code, message); const diagnostic = new EvidenceWriteDiagnostic();
    switch (this.kind) {
      case 'Technical': return this.detail as NativeHostError;
      case 'Identified': {const detail = this.detail as {id: string; cause: ClaimsError}, error = detail.cause.native(); if (error.evidenceWrite !== null) error.evidenceWrite.objectId = detail.id; return error;}
      case 'RevisionConflict': error.currentRevision = this.detail as bigint; break;
      case 'Database': diagnostic.phase = 'execution'; diagnostic.databaseError = SafeDatabaseError.sql('execution', this.detail); break;
      case 'Settled': {const failure = this.detail as BoundaryFailure<ClaimsError>; diagnostic.phase = failure.phase; diagnostic.outcome = failure.outcome; diagnostic.rollbackError = failure.rollbackError; error = failure.failure.error.native(); diagnostic.databaseError = error.evidenceWrite?.databaseError ?? null; if (diagnostic.outcome === 'unknown') error.message = '证据保存结果未知，禁止自动重试，请重开后核对。' + error.message; break;}
      case 'Readback': {const detail = this.detail as {id: string | null; cause: ClaimsError}; error = detail.cause.native(); diagnostic.phase = 'postcommit-read'; diagnostic.outcome = 'committed'; diagnostic.objectId = detail.id; diagnostic.databaseError = error.evidenceWrite?.databaseError ?? null; error.message = '证据操作已提交但读回失败，请刷新核对，禁止自动重放。' + error.message; break;}
      case 'StatementFailure': error = (this.detail as ClaimsError).native(); diagnostic.phase = 'link-insert'; diagnostic.outcome = 'statementFailed'; diagnostic.databaseError = error.evidenceWrite?.databaseError ?? null; break;
    }
    error.evidenceWrite = diagnostic; return error;
  }
  override toString(): string {return this.message;}
}
