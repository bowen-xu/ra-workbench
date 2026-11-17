// Original catalog/save/execute.rs. Explicit commit/rollback and post-commit item capture retain one guard.
import {randomUUID} from 'node:crypto';
import type {CatalogSavePlan} from '@research-assistant/workbench-backend-sdk/catalog-save';
import type {DatabaseGuard} from '../../../data-interface/database.mts';
import type {Connection} from '../../../storage/connection.mts';
import {run as guarded} from '../../../data-interface/guarded-transaction.mts';
import {PluginDataError} from '../../../data-interface/plugin-resources.mts';
import {captureItems, type CatalogResources} from '../data.mts';
import {SaveFailure, SaveOutcome, SafeDatabaseError, type SaveCause} from './error.mts';
import type {SaveResources} from './resources.mts';
import type {CommittedCatalogRows} from '../save.mts';
import * as steps from './steps.mts';
type Outcome<T> = {Ok: T} | {Err: SaveFailure};
interface Settlement<T> {readonly value: Outcome<T>; readonly unknown: boolean}
function take<T>(result: Outcome<T>): T {if ('Err' in result) throw result.Err; return result.Ok;}
export async function probeBegin(db: DatabaseGuard): Promise<void> {
  take(await guarded(db, async connection => {
    const wasAutocommit = !connection.inTransaction;
    try {await connection.exec('BEGIN DEFERRED');} catch (cause) {
      const unknown = wasAutocommit && connection.inTransaction;
      return {value: {Err: SaveFailure.database(SafeDatabaseError.sql('begin', cause), unknown ? SaveOutcome.Unknown : SaveOutcome.NotStarted)}, unknown};
    }
    let cause: unknown = null; try {await connection.exec('ROLLBACK');} catch (failure) {cause = failure;}
    if (cause === null && !connection.inTransaction) return {value: {Ok: undefined}, unknown: false};
    return {value: {Err: SaveFailure.database(cause === null ? SafeDatabaseError.invariant('catalog_save_transaction_unsettled', 'rollback') : SafeDatabaseError.sql('rollback', cause), SaveOutcome.Unknown)}, unknown: true};
  }));
}
export async function persist(db: DatabaseGuard, resources: SaveResources, catalog: CatalogResources, plan: CatalogSavePlan): Promise<CommittedCatalogRows> {
  if (resources.packageKey() !== catalog.packageKey()) throw SaveFailure.database(SafeDatabaseError.invariant('plugin_data_resource_mismatch', 'scope'), SaveOutcome.NotStarted);
  return take(await guarded(db, connection => run(connection, resources, catalog, plan)));
}
async function run(connection: Connection, resources: SaveResources, catalog: CatalogResources, plan: CatalogSavePlan): Promise<Settlement<CommittedCatalogRows>> {
  const wasAutocommit = !connection.inTransaction;
  try {await connection.exec('BEGIN DEFERRED');} catch (cause) {const unknown = wasAutocommit && connection.inTransaction; return {value: {Err: SaveFailure.database(SafeDatabaseError.sql('begin', cause), unknown ? SaveOutcome.Unknown : SaveOutcome.NotStarted)}, unknown};}
  const itemId = plan.item.id ?? randomUUID();
  try {await steps.save(connection, resources, plan, itemId);} catch (cause) {if (!(cause instanceof PluginDataError)) throw cause; return failed(connection, {kind: 'data', diagnostic: cause});}
  try {await connection.exec('COMMIT');} catch (cause) {
    const failure: SaveCause = {kind: 'database', diagnostic: SafeDatabaseError.sql('commit', cause)};
    if (!connection.inTransaction) return {value: {Err: new SaveFailure(failure, SaveOutcome.Unknown)}, unknown: true};
    return failed(connection, failure);
  }
  if (connection.inTransaction) return {value: {Err: SaveFailure.database(SafeDatabaseError.invariant('catalog_save_transaction_unsettled', 'commit'), SaveOutcome.Unknown)}, unknown: true};
  try {return {value: {Ok: {itemId, items: await captureItems(connection, catalog, [itemId])}}, unknown: false};}
  catch (cause) {if (!(cause instanceof PluginDataError)) throw cause; return {value: {Err: new SaveFailure({kind: 'data', diagnostic: cause}, SaveOutcome.Committed(itemId))}, unknown: false};}
}
async function failed<T>(connection: Connection, cause: SaveCause): Promise<Settlement<T>> {
  let rollback: unknown = null; try {await connection.exec('ROLLBACK');} catch (failure) {rollback = failure;}
  const unknown = rollback !== null || connection.inTransaction, failure = new SaveFailure(cause, unknown ? SaveOutcome.Unknown : SaveOutcome.RolledBack);
  if (unknown) failure.rollbackError = rollback === null ? SafeDatabaseError.invariant('catalog_save_transaction_unsettled', 'rollback') : SafeDatabaseError.sql('rollback', rollback);
  return {value: {Err: failure}, unknown};
}
