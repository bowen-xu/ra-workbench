// Original metadata/execute.rs. Full apply retains both original commits and their distinct outcomes.
import {randomUUID} from 'node:crypto';
import type {DataValue} from '@research-assistant/workbench-backend-sdk/data';
import type {MetadataPreparationV1, MetadataFullApplyPlanV1} from '@research-assistant/workbench-backend-sdk/metadata';
import type {Connection} from '../../storage/connection.mts';
import type {DatabaseGuard} from '../../data-interface/database.mts';
import {run as guarded} from '../../data-interface/guarded-transaction.mts';
import {PluginDataError} from '../../data-interface/plugin-resources.mts';
import {captureItems, type CatalogResources} from '../literature-catalog/data.mts';
import {persist, probeBegin, SaveFailure, SaveOutcome, type SaveResources, type CommittedCatalogRows} from '../literature-catalog/save.mts';
import {MetadataFailure, type MetadataPhaseOutcome, type MetadataProblem} from './outcome.mts';
import type {MetadataResources} from './resources.mts';
import * as operations from './execute/operations.mts';
type ApplyResult = {Ok: MetadataExecution} | {Err: MetadataFailure};
export type MetadataExecution = {kind: 'item'; value: CommittedCatalogRows} | {kind: 'done'};
/** Original StepResult error tuple, retained as an internal Node exception. */
export class StepFailure extends Error {constructor(readonly phase: string, readonly problem: MetadataProblem) {super('metadata_step');}}
export async function apply(guard: DatabaseGuard, resources: MetadataResources, catalog: CatalogResources, save: SaveResources, preparation: MetadataPreparationV1): Promise<MetadataExecution> {
  if (resources.packageKey() !== catalog.packageKey() || resources.packageKey() !== save.packageKey()) throw new MetadataFailure('scope', {kind: 'binding'}, {state: 'notStarted'});
  if (preparation.kind === 'fullApply') return full(guard, resources, catalog, save, preparation.plan);
  const result = await guarded<ApplyResult>(guard, async db => {
    try {let result: MetadataExecution; switch (preparation.kind) {case 'update': result = await operations.update(db, resources, catalog, preparation.plan); break; case 'confirm': result = await operations.confirm(db, resources, catalog, preparation.outcome); break; case 'fieldsApply': result = await operations.fields(db, resources, catalog, preparation.outcome); break; case 'reject': result = await operations.reject(db, resources, preparation.plan); break;} return {value: {Ok: result} as const, unknown: false};}
    catch (cause) {if (!(cause instanceof MetadataFailure)) throw cause; return {value: {Err: cause} as const, unknown: cause.outcome.state === 'unknown'};}
  }); if ('Err' in result) throw result.Err; return result.Ok;
}
async function full(guard: DatabaseGuard, resources: MetadataResources, catalog: CatalogResources, save: SaveResources, plan: MetadataFullApplyPlanV1): Promise<MetadataExecution> {
  if (plan.save.kind === 'rejected') {
    try {await probeBegin(guard);} catch (cause) {if (!(cause instanceof SaveFailure)) throw cause; throw firstSaveFailure(cause, plan.input.header.itemId);}
    const reason = plan.save.reason, failure = new MetadataFailure('first-save-validation', {kind: 'domain', diagnostic: reason.kind === 'unsupportedType' ? {kind: 'unsupportedType', itemType: reason.itemType} : {kind: 'emptyTitle'}}, {state: 'rolledBack'}); failure.firstSave = SaveOutcome.RolledBack; failure.itemId = plan.input.header.itemId; throw failure;
  }
  let first; try {first = await persist(guard, save, catalog, plan.save.plan);} catch (cause) {if (!(cause instanceof SaveFailure)) throw cause; throw firstSaveFailure(cause, plan.input.header.itemId);} const firstOutcome = SaveOutcome.Committed(first.itemId);
  if (first.items[0] === undefined || first.items[0].main.rows.length === 0) {const error = new MetadataFailure('first-save-read', {kind: 'domain', diagnostic: {kind: 'notFound'}}, {state: 'committed'}); error.itemId = first.itemId; error.firstSave = firstOutcome; throw error;}
  const result = await guarded<ApplyResult>(guard, async db => {try {return {value: {Ok: await operations.fullSecond(db, resources, catalog, plan, first.itemId)} as const, unknown: false};} catch (cause) {if (!(cause instanceof MetadataFailure)) throw cause; cause.firstSave = firstOutcome; cause.itemId = first.itemId; return {value: {Err: cause} as const, unknown: cause.outcome.state === 'unknown'};}}); if ('Err' in result) throw result.Err; return result.Ok;
}
function firstSaveFailure(error: SaveFailure, knownItemId: string | null): MetadataFailure {const state = error.outcome.status, itemId = state === 'committed' ? error.outcome.itemId : knownItemId, failure = new MetadataFailure('first-save', error.cause, {state}); failure.firstSave = error.outcome; failure.itemId = itemId; failure.rollbackError = error.rollbackError; return failure;}
export async function current(db: Connection, catalog: CatalogResources, id: string, outcome: MetadataPhaseOutcome): Promise<CommittedCatalogRows> {
  let items; try {items = await captureItems(db, catalog, [id]);} catch (cause) {if (!(cause instanceof PluginDataError)) throw cause; throw new MetadataFailure('item-read', {kind: 'data', diagnostic: cause}, outcome);} if (items[0] === undefined || items[0].main.rows.length === 0) throw new MetadataFailure('item-read', {kind: 'domain', diagnostic: {kind: 'notFound'}}, outcome); return {itemId: id, items};
}
export function text(value: string): DataValue {return {kind: 'text', value};}
export function optionalText(value: string | null): DataValue {return value === null ? {kind: 'null', value: null} : text(value);}
export function year(value: number | null): DataValue {return value === null ? {kind: 'null', value: null} : {kind: 'integer', value: BigInt(value)};}
export function uuid(): DataValue {return text(randomUUID());}
export async function write(tx: Connection, resources: MetadataResources, key: string, args: DataValue[]): Promise<bigint> {try {return await resources.writeIn(tx, key, args);} catch (cause) {if (!(cause instanceof PluginDataError)) throw cause; throw new StepFailure(key, {kind: 'data', diagnostic: cause});}}
