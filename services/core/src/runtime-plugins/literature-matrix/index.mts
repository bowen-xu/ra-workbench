// Original literature_matrix/mod.rs. Core executes fixed storage; selected Native supplies finite policy.
import type {EvidenceMatrix, EvidenceMatrixCell, EvidenceMatrixDraft, EvidenceMatrixCellDraft, MatrixValidationInputV1} from '@research-assistant/workbench-backend-sdk/evidence-matrix';
import type {Connection} from '../../storage/connection.mts';
import {Flow} from '../../ai/structured-resource-validation/flow.mts';
import {BoundaryError, OwnedTransaction, settleWith, confirmWith} from '../../hbs-storage/boundary.mts';
import {MatrixError} from './error.mts';
import {MatrixSql} from './resources.mts';
import {listMatricesFrom, listMatrixCellsFrom, saveMatrixFrom, saveMatrixCellFrom} from './repository.mts';
export {MatrixError, MatrixSql, listMatricesFrom, listMatrixCellsFrom, saveMatrixFrom, saveMatrixCellFrom};
export type {MatrixDiagnostic} from './error.mts';
export * as commands from './commands.mts'; export * as context from './context.mts';
export interface MatrixPolicy {validate(input: MatrixValidationInputV1): void | Promise<void>}
export type MatrixRequest = {kind: 'list'; projectId: string} | {kind: 'listCells'; matrixId: string} | {kind: 'save'; draft: EvidenceMatrixDraft} | {kind: 'saveCell'; draft: EvidenceMatrixCellDraft};
export type MatrixResult = {kind: 'matrices'; value: EvidenceMatrix[]} | {kind: 'cells'; value: EvidenceMatrixCell[]} | {kind: 'matrix'; value: EvidenceMatrix} | {kind: 'cell'; value: EvidenceMatrixCell};
export async function execute(sql: MatrixSql, db: Connection, policy: MatrixPolicy, request: MatrixRequest): Promise<MatrixResult> {switch (request.kind) {case 'list': return {kind: 'matrices', value: await listMatricesFrom(sql, db, request.projectId)}; case 'listCells': return {kind: 'cells', value: await listMatrixCellsFrom(sql, db, request.matrixId)}; case 'save': return {kind: 'matrix', value: await saveMatrixFrom(sql, policy, true, db, request.draft)}; case 'saveCell': return {kind: 'cell', value: await saveMatrixCellFrom(sql, policy, true, db, request.draft)};}}
export async function settle<T>(db: Connection, tx: OwnedTransaction, result: {ok: true; value: T} | {ok: false; error: MatrixError}, explicit: boolean): Promise<T> {
  const converted = result.ok ? result : {ok: false, error: Flow.original(result.error)} as const, settled = await settleWith(tx, converted, 'write', explicit, true, cause => new MatrixError('Database', cause), cause => new MatrixError('InvalidInput', cause));
  try {return confirmWith(db, settled, explicit, cause => new MatrixError('InvalidInput', cause));} catch (cause) {if (!(cause instanceof BoundaryError)) throw cause; if (cause.kind === 'pause') throw new Error('matrix writes never suspend'); if (explicit) throw new MatrixError('Settled', cause.failure); throw cause.failure.failure.error;}
}
