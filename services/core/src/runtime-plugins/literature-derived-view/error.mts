// Original literature_derived_view/error.rs. Diagnostic identity survives settled and postcommit failures.
import type {DerivedViewInputV1} from '@research-assistant/workbench-backend-sdk/derived-view/manual';
import {AiError} from '../../ai/error.mts';
import type {BoundaryFailure} from '../../hbs-storage/boundary.mts';
import {NativeHostError, type StorageMutationDiagnostic} from '../native/diagnostics.mts';
import {NativeProfile} from '../native/profile.mts';
import {SafeDatabaseError} from '../native/safe-database-error.mts';
export type DerivedDiagnostic = StorageMutationDiagnostic;
export type DerivedErrorKind = 'Database' | 'InvalidInput' | 'NotFound' | 'RevisionConflict' | 'Need' | 'Technical' | 'Settled' | 'Readback' | 'Identified';
interface Identified {id: string; revision?: bigint | null; cause: DerivedError}
export class DerivedError extends Error {
  constructor(readonly kind: DerivedErrorKind, readonly detail?: unknown) {super(kind === 'Database' ? '研究综合数据保存失败' : kind === 'InvalidInput' ? String(detail) : kind === 'NotFound' ? '找不到参考条目' : kind === 'RevisionConflict' ? `参考条目版本冲突；当前版本为 v${detail}` : kind === 'Need' ? 'derived-view validation pending' : kind === 'Technical' ? String(detail) : kind === 'Settled' ? 'derived-view transaction settlement' : kind === 'Readback' ? 'derived-view committed readback failed' : 'derived-view operation failed'); this.name = 'DerivedError';}
  static fromAi(error: AiError): DerivedError {if (error.kind === 'Database') return new DerivedError('Database', error.databaseError); if (error.kind === 'InvalidInput') return new DerivedError('InvalidInput', error.detail); throw new Error('derived validation only returns original input and database errors');}
  needsRecovery(): boolean {if (this.kind === 'Settled') return (this.detail as BoundaryFailure<DerivedError>).needsRecovery(); if (this.kind === 'Identified') return (this.detail as Identified).cause.needsRecovery(); return false;}
  native(): NativeHostError {
    let code = 'plugin_host_response_mismatch', message = '派生视图操作未完成。'; if (this.kind === 'InvalidInput') {code = 'invalid_input'; message = String(this.detail);} else if (this.kind === 'NotFound') {code = 'not_found'; message = this.message;} else if (this.kind === 'RevisionConflict') {code = 'revision_conflict'; message = this.message;} else if (this.kind === 'Database') {code = 'storage_error'; message = `研究综合数据保存失败：${SafeDatabaseError.sql('execution', this.detail)}`;}
    let error = NativeHostError.forProfile(NativeProfile.NoteTraceDecision, code, message), diagnostic: DerivedDiagnostic = {phase: 'validation', outcome: 'notStarted', objectId: null, revision: null, databaseError: null, rollbackError: null};
    if (this.kind === 'Identified') {const value = this.detail as Identified; error = value.cause.native(); if (error.derivedView !== null) error.derivedView.objectId = value.id; return error;}
    if (this.kind === 'Technical') return this.detail as NativeHostError;
    if (this.kind === 'RevisionConflict') error.currentRevision = this.detail as bigint;
    else if (this.kind === 'Database') diagnostic = {...diagnostic, phase: 'execution', databaseError: SafeDatabaseError.sql('execution', this.detail)};
    else if (this.kind === 'Settled') {const failure = this.detail as BoundaryFailure<DerivedError>; error = failure.failure.error.native(); diagnostic = {...diagnostic, phase: failure.phase, outcome: failure.outcome, rollbackError: failure.rollbackError, databaseError: error.derivedView?.databaseError ?? null}; if (diagnostic.outcome === 'unknown') error.message = '派生视图操作结果未知，禁止自动重试；请重开后核对。' + error.message;}
    else if (this.kind === 'Readback') {const value = this.detail as Identified; error = value.cause.native(); diagnostic = {...diagnostic, phase: 'postcommit-read', outcome: 'committed', objectId: value.id, revision: value.revision ?? null, databaseError: error.derivedView?.databaseError ?? null}; error.message = '派生视图操作已提交但读回失败，请刷新核对，禁止自动重放。' + error.message;}
    error.derivedView = diagnostic; return error;
  }
}
