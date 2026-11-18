// Original manual.rs. Provenance suspension confirms rollback on the original transaction.
import type {DerivedResearchView, DerivedResearchViewDraft, DerivedValidationInputV1} from '@research-assistant/workbench-backend-sdk/derived-view';
import type {DerivedViewInputV1} from '@research-assistant/workbench-backend-sdk/derived-view/manual';
import {Flow} from '../../ai/structured-resource-validation/flow.mts';
import {BoundaryError, OwnedTransaction, settleWith, confirmWith} from '../../hbs-storage/boundary.mts';
import type {Connection} from '../../storage/connection.mts';
import {DerivedError} from './error.mts';
import {DerivedSql} from './resources.mts';
import {listDerivedViewsFrom, saveDerivedViewFrom} from './repository.mts';
export interface DerivedPolicy {validate(input: DerivedValidationInputV1): void | Promise<void>; provenance(current: string, review: string): string | Promise<string>}
export type DerivedRequest = {kind: 'list'; projectId: string} | {kind: 'save'; draft: DerivedResearchViewDraft};
export type DerivedResult = {kind: 'views'; value: DerivedResearchView[]} | {kind: 'view'; value: DerivedResearchView};
export async function execute(sql: DerivedSql, db: Connection, policy: DerivedPolicy, request: DerivedRequest): Promise<DerivedResult> {return request.kind === 'list' ? {kind: 'views', value: await listDerivedViewsFrom(sql, db, request.projectId)} : {kind: 'view', value: await saveDerivedViewFrom(sql, policy, true, db, request.draft)};}
export async function settle<T>(db: Connection, tx: OwnedTransaction, result: {ok: true; value: T} | {ok: false; error: DerivedError}, explicit: boolean): Promise<T> {
  const flow = result.ok ? result : {ok: false, error: result.error.kind === 'Need' ? Flow.need<DerivedError, DerivedViewInputV1>(result.error.detail as DerivedViewInputV1) : Flow.original(result.error)} as const;
  const settled = await settleWith(tx, flow, 'write', explicit, true, cause => new DerivedError('Database', cause), cause => new DerivedError('InvalidInput', cause)); try {return confirmWith(db, settled, explicit, cause => new DerivedError('InvalidInput', cause));} catch (cause) {if (!(cause instanceof BoundaryError)) throw cause; if (cause.kind === 'pause') throw new DerivedError('Need', cause.pause.need()); if (explicit) throw new DerivedError('Settled', cause.failure); throw cause.failure.failure.error;}
}
