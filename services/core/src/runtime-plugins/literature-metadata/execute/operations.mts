// Original metadata/execute/operations.rs. Preserve original validation/read/write/commit/readback positions.
import type {DataValue} from '@research-assistant/workbench-backend-sdk/data';
import type {MetadataUpdatePlanV1, MetadataConfirmOutcomeV1, MetadataFieldsApplyOutcomeV1, MetadataFullApplyPlanV1, MetadataRejectPlanV1} from '@research-assistant/workbench-backend-sdk/metadata';
import type {Connection} from '../../../storage/connection.mts';
import {PluginDataError} from '../../../data-interface/plugin-resources.mts';
import type {CatalogResources} from '../../literature-catalog/data.mts';
import {MetadataFailure, type MetadataPhaseOutcome} from '../outcome.mts';
import type {MetadataResources} from '../resources.mts';
import {current, StepFailure, write, text, optionalText, type MetadataExecution} from '../execute.mts';
import * as transaction from './transaction.mts';
import * as patch from './patch.mts';
import * as derivation from './derivation.mts';
export function update(db: Connection, resources: MetadataResources, catalog: CatalogResources, plan: MetadataUpdatePlanV1): Promise<MetadataExecution> {
  const id = plan.input.itemId; return itemFailure(async () => {
    await current(db, catalog, id, {state: 'notStarted'}); await transaction.run(db, async tx => {
      let rows; try {rows = await resources.read(tx, 'provenance-confirmed', [text(id), text(plan.fieldName)], 'firstOptional', ['Bool']);} catch (cause) {if (!(cause instanceof PluginDataError)) throw cause; throw new StepFailure('provenance-confirmed', {kind: 'data', diagnostic: cause});}
      let unconfirmed: boolean; if (rows.rows.length === 0) unconfirmed = false; else if (rows.rows.length === 1 && rows.rows[0]?.length === 1 && rows.rows[0][0]?.kind === 'integer') unconfirmed = rows.rows[0][0].value === 0n; else throw new StepFailure('provenance-confirmed', {kind: 'binding'});
      await patch.apply(tx, resources, id, plan.patch); await write(tx, resources, 'item-timestamp', [text(id)]); await derivation.provenance(tx, resources, id, plan.fieldName, unconfirmed ? plan.sources.unconfirmed : plan.sources.otherwise); await derivation.refresh(tx, resources, id, plan.derivation);
    }); return {kind: 'item', value: await current(db, catalog, id, {state: 'committed'})};
  }, id);
}
export function confirm(db: Connection, resources: MetadataResources, catalog: CatalogResources, outcome: MetadataConfirmOutcomeV1): Promise<MetadataExecution> {
  const id = outcome.input.itemId; return itemFailure(async () => {
    await current(db, catalog, id, {state: 'notStarted'}); if (outcome.status === 'rejected') throw new MetadataFailure('confirmation-validation', {kind: 'domain', diagnostic: outcome.error}, {state: 'notStarted'});
    await transaction.run(db, async tx => {for (const field of outcome.fields) if (await write(tx, resources, 'confirm-field', [text(id), text(field.fieldName)]) === 0n) throw new StepFailure('confirm-field', {kind: 'domain', diagnostic: field.missingProvenance});});
    return {kind: 'item', value: await current(db, catalog, id, {state: 'committed'})};
  }, id);
}
export async function fields(db: Connection, resources: MetadataResources, catalog: CatalogResources, outcome: MetadataFieldsApplyOutcomeV1): Promise<MetadataExecution> {
  if (outcome.status === 'rejected') {const failure = new MetadataFailure('fields-validation', {kind: 'domain', diagnostic: outcome.error}, {state: 'notStarted'}); failure.itemId = outcome.input.header.itemId; throw failure;} const input = outcome.input, id = input.header.itemId; if (id === null) throw new MetadataFailure('fields-input', {kind: 'binding'}, {state: 'notStarted'});
  return itemFailure(async () => {
    await transaction.run(db, async tx => {
      for (const decision of outcome.decisions) switch (decision.choice) {case 'candidate': await patch.apply(tx, resources, id, decision.patch); await derivation.provenance(tx, resources, id, decision.fieldName, decision.provenance); break; case 'current': if (await write(tx, resources, 'confirm-current-field', [text(id), text(decision.fieldName)]) === 0n) await derivation.provenance(tx, resources, id, decision.fieldName, decision.onMissing); break;}
      await write(tx, resources, 'item-timestamp', [text(id)]); await derivation.refresh(tx, resources, id, outcome.derivation); await finish(tx, resources, input.candidateId, id, input.header.importResultId);
    }); return {kind: 'item', value: await current(db, catalog, id, {state: 'committed'})};
  }, id);
}
export async function fullSecond(db: Connection, resources: MetadataResources, catalog: CatalogResources, plan: MetadataFullApplyPlanV1, id: string): Promise<MetadataExecution> {
  await transaction.run(db, async tx => {for (const source of plan.fieldSources) await write(tx, resources, 'candidate-provenance-upsert', [text(id), text(source.fieldName), text(source.provenance.sourceKind), optionalText(source.provenance.sourceReference)]); await finish(tx, resources, plan.input.candidateId, id, plan.input.header.importResultId);}); return {kind: 'item', value: await current(db, catalog, id, {state: 'committed'})};
}
async function finish(tx: Connection, resources: MetadataResources, candidateId: string, itemId: string, resultId: string | null): Promise<void> {await write(tx, resources, 'candidate-applied', [text(candidateId)]); if (resultId !== null) {await write(tx, resources, 'result-imported', [text(resultId), text(itemId)]); await write(tx, resources, 'job-completed', [text(resultId)]);}}
export async function reject(db: Connection, resources: MetadataResources, plan: MetadataRejectPlanV1): Promise<MetadataExecution> {
  if (db.inTransaction) throw new MetadataFailure('admission', {kind: 'owner', diagnostic: 'connection_unsettled'}, {state: 'unknown'}); const completed: string[] = [], affected = await statement(db, resources, 'candidate-rejected', [text(plan.input.candidateId)], completed);
  if (affected === 0n) {const error = new MetadataFailure('candidate-rejected', {kind: 'domain', diagnostic: plan.zeroAffected}, {state: 'statementReturned', affectedRows: affected}); error.completedStatements = completed; throw error;}
  if (plan.input.importResultId !== null) {await statement(db, resources, 'result-cancelled', [text(plan.input.importResultId)], completed); await statement(db, resources, 'job-cancelled', [text(plan.input.importResultId)], completed);} return {kind: 'done'};
}
async function statement(db: Connection, resources: MetadataResources, key: string, args: DataValue[], completed: string[]): Promise<bigint> {
  let result: {Ok: bigint} | {Err: PluginDataError}; try {result = {Ok: await resources.writeOnConnection(db, key, args)};} catch (cause) {if (!(cause instanceof PluginDataError)) throw cause; result = {Err: cause};} const settled = !db.inTransaction;
  let error: MetadataFailure;
  if ('Err' in result) {const state = !settled ? 'unknown' : ['validate', 'prepare', 'parameters'].includes(result.Err.phase) ? 'notStarted' : 'statementFailed'; error = new MetadataFailure(key, {kind: 'data', diagnostic: result.Err}, {state});}
  else if (!settled) error = new MetadataFailure(key, {kind: 'owner', diagnostic: 'connection_unsettled'}, {state: 'unknown'});
  else {completed.push(key); return result.Ok;}
  error.completedStatements = [...completed]; throw error;
}
async function itemFailure(operation: () => Promise<MetadataExecution>, id: string): Promise<MetadataExecution> {try {return await operation();} catch (cause) {if (!(cause instanceof MetadataFailure)) throw cause; cause.itemId = id; throw cause;}}
