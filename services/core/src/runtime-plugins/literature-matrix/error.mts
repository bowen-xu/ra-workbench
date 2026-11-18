// Original literature_matrix/error.rs. Diagnostic identity survives settled and postcommit failures.
import type {MatrixValidationInputV1} from '@research-assistant/workbench-backend-sdk/evidence-matrix';
import type {BoundaryFailure} from '../../hbs-storage/boundary.mts';
import {NativeHostError, type StorageMutationDiagnostic} from '../native/diagnostics.mts';
import {NativeProfile} from '../native/profile.mts';
import {SafeDatabaseError} from '../native/safe-database-error.mts';
export type MatrixDiagnostic = StorageMutationDiagnostic;
export type MatrixErrorKind = 'Database' | 'InvalidInput' | 'NotFound' | 'RevisionConflict' | 'Need' | 'Technical' | 'Settled' | 'Readback' | 'Identified';
interface Identified {id: string; revision?: bigint | null; cause: MatrixError}
export class MatrixError extends Error {
  constructor(readonly kind: MatrixErrorKind, readonly detail?: unknown) {super(kind === 'Database' ? '研究综合数据保存失败' : kind === 'InvalidInput' ? String(detail) : kind === 'NotFound' ? '找不到参考条目' : kind === 'RevisionConflict' ? `参考条目版本冲突；当前版本为 v${detail}` : kind === 'Need' ? 'matrix validation pending' : kind === 'Technical' ? String(detail) : kind === 'Settled' ? 'matrix transaction settlement' : kind === 'Readback' ? 'matrix committed readback failed' : 'matrix operation failed'); this.name = 'MatrixError';}
  needsRecovery(): boolean {if (this.kind === 'Settled') return (this.detail as BoundaryFailure<MatrixError>).needsRecovery(); if (this.kind === 'Identified') return (this.detail as Identified).cause.needsRecovery(); return false;}
  native(): NativeHostError {
    let code = 'plugin_host_response_mismatch', message = '证据矩阵操作未完成。'; if (this.kind === 'InvalidInput') {code = 'invalid_input'; message = String(this.detail);} else if (this.kind === 'NotFound') {code = 'not_found'; message = this.message;} else if (this.kind === 'RevisionConflict') {code = 'revision_conflict'; message = this.message;} else if (this.kind === 'Database') {code = 'storage_error'; message = `研究综合数据保存失败：${SafeDatabaseError.sql('execution', this.detail)}`;}
    let error = NativeHostError.forProfile(NativeProfile.NoteTraceDecision, code, message), diagnostic: MatrixDiagnostic = {phase: 'validation', outcome: 'notStarted', objectId: null, revision: null, databaseError: null, rollbackError: null};
    if (this.kind === 'Identified') {const value = this.detail as Identified; error = value.cause.native(); if (error.evidenceMatrix !== null) error.evidenceMatrix.objectId = value.id; return error;}
    if (this.kind === 'Technical') return this.detail as NativeHostError;
    if (this.kind === 'RevisionConflict') error.currentRevision = this.detail as bigint;
    else if (this.kind === 'Database') diagnostic = {...diagnostic, phase: 'execution', databaseError: SafeDatabaseError.sql('execution', this.detail)};
    else if (this.kind === 'Settled') {const failure = this.detail as BoundaryFailure<MatrixError>; error = failure.failure.error.native(); diagnostic = {...diagnostic, phase: failure.phase, outcome: failure.outcome, rollbackError: failure.rollbackError, databaseError: error.evidenceMatrix?.databaseError ?? null}; if (diagnostic.outcome === 'unknown') error.message = '矩阵操作结果未知，禁止自动重试；请重开后核对。' + error.message;}
    else if (this.kind === 'Readback') {const value = this.detail as Identified; error = value.cause.native(); diagnostic = {...diagnostic, phase: 'postcommit-read', outcome: 'committed', objectId: value.id, revision: value.revision ?? null, databaseError: error.evidenceMatrix?.databaseError ?? null}; error.message = '矩阵操作已提交但读回失败，请刷新核对，禁止自动重放。' + error.message;}
    error.evidenceMatrix = diagnostic; return error;
  }
}
