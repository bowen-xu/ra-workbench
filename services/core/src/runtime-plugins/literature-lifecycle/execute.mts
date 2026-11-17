// Original lifecycle/execute.rs. Preserve statement FAIL effects and explicit batch settlement.
import {isDeepStrictEqual} from 'node:util';
import type {LifecycleRequestV1 as Request} from '@research-assistant/workbench-backend-sdk/literature-lifecycle';
import {PluginDataError} from '../../data-interface/plugin-resources.mts';
import type {DatabaseGuard} from '../../data-interface/database.mts';
import {run as guarded} from '../../data-interface/guarded-transaction.mts';
import type {Connection} from '../../storage/connection.mts';
import {SafeDatabaseError} from '../native/safe-database-error.mts';
import {LifecycleFailure, type LifecycleProblem as Problem} from './outcome.mts';
import type {LifecycleResources} from './resources.mts';
type Result = {Ok: undefined} | {Err: LifecycleFailure};
type Settlement = {value: Result; unknown: boolean};
const text = (value: string) => ({kind: 'text' as const, value});
export function checkPreparation(request: Request, prepared: Request, ids: readonly string[]): void {
  const expected = request.kind === 'trashMany' ? [...new Set(request.itemIds)].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))) : [];
  if (!(isDeepStrictEqual(request, prepared) && (request.kind === 'trashMany' ? ids.length !== 0 && isDeepStrictEqual(ids, expected) : ids.length === 0))) throw new LifecycleFailure('preparation', {kind: 'binding'}, {state: 'notDispatched'});
}
export async function apply(guard: DatabaseGuard, resources: LifecycleResources, request: Request, ids: readonly string[]): Promise<void> {
  checkPreparation(request, request, ids);
  const result = await guarded(guard, db => request.kind === 'trashMany' || request.kind === 'setProjects' ? transaction(db, resources, request, ids) : single(db, resources, request)); if ('Err' in result) throw result.Err;
}
async function single(db: Connection, resources: LifecycleResources, request: Request): Promise<Settlement> {
  if (db.inTransaction) return {value: {Err: new LifecycleFailure('admission', {kind: 'owner', diagnostic: 'connection_unsettled'}, {state: 'unknown'})}, unknown: true};
  let resource, id: string;
  switch (request.kind) {case 'archive': resource = resources.archive; id = request.itemId; break; case 'restore': resource = resources.restore; id = request.itemId; break; case 'trash': resource = resources.trash; id = request.itemId; break; case 'restoreTrash': resource = resources.restoreTrash; id = request.itemId; break; default: return {value: {Err: new LifecycleFailure('dispatch', {kind: 'binding'}, {state: 'notDispatched'})}, unknown: false};}
  let written: {Ok: bigint} | {Err: PluginDataError}; try {written = {Ok: await resources.write(db, resource, [text(id)])};} catch (cause) {if (!(cause instanceof PluginDataError)) throw cause; written = {Err: cause};}
  const settled = !db.inTransaction; let result: Result;
  if ('Err' in written) {const state = !settled ? 'unknown' : ['validate', 'prepare', 'parameters'].includes(written.Err.phase) ? 'notDispatched' : 'statementFailed'; result = {Err: new LifecycleFailure('statement', {kind: 'data', diagnostic: written.Err}, {state})};}
  else if (!settled) result = {Err: new LifecycleFailure('statement', {kind: 'owner', diagnostic: 'connection_unsettled'}, {state: 'unknown'})};
  else {const problem = await checkedEffect(db, resources, written.Ok); result = problem === null ? {Ok: undefined} : {Err: new LifecycleFailure('statement-result', problem, {state: 'statementReturned', affectedRows: written.Ok})};}
  return {value: result, unknown: !settled};
}
async function checkedEffect(db: Connection, resources: LifecycleResources, affected: bigint): Promise<Problem | null> {
  let missing; try {missing = await resources.missing(db, affected);} catch (cause) {if (!(cause instanceof PluginDataError)) throw cause; return {kind: 'data', diagnostic: cause};}
  return missing === null ? null : {kind: missing === 'not_found' ? 'missing' : 'binding'};
}
async function transaction(db: Connection, resources: LifecycleResources, request: Request, ids: readonly string[]): Promise<Settlement> {
  const wasAutocommit = !db.inTransaction;
  try {await db.exec('BEGIN DEFERRED');} catch (cause) {const unknown = wasAutocommit && db.inTransaction; return {value: {Err: new LifecycleFailure('begin', {kind: 'database', diagnostic: SafeDatabaseError.sql('begin', cause)}, {state: unknown ? 'unknown' : 'notDispatched'})}, unknown};}
  const problem = await transactionSteps(db, resources, request, ids); if (problem !== null) return failed(db, 'transaction', problem);
  try {await db.exec('COMMIT');} catch (cause) {const problem: Problem = {kind: 'database', diagnostic: SafeDatabaseError.sql('commit', cause)}; if (!db.inTransaction) return {value: {Err: new LifecycleFailure('commit', problem, {state: 'unknown'})}, unknown: true}; return failed(db, 'commit', problem);}
  if (db.inTransaction) return {value: {Err: new LifecycleFailure('commit', {kind: 'owner', diagnostic: 'connection_unsettled'}, {state: 'unknown'})}, unknown: true}; return {value: {Ok: undefined}, unknown: false};
}
async function transactionSteps(db: Connection, resources: LifecycleResources, request: Request, ids: readonly string[]): Promise<Problem | null> {
  try {
    switch (request.kind) {
      case 'trashMany': for (const id of ids) {const affected = await resources.write(db, resources.trash, [text(id)]), problem = await checkedEffect(db, resources, affected); if (problem !== null) return problem;} break;
      case 'setProjects': await resources.write(db, resources.projectDelete, [text(request.itemId)]); for (const project of request.projectIds) await resources.write(db, resources.projectInsert, [text(project), text(request.itemId)]); break;
      default: return {kind: 'binding'};
    } return null;
  } catch (cause) {if (!(cause instanceof PluginDataError)) throw cause; return {kind: 'data', diagnostic: cause};}
}
async function failed(db: Connection, phase: string, problem: Problem): Promise<Settlement> {
  let rollback: SafeDatabaseError | null = null; try {await db.exec('ROLLBACK'); if (db.inTransaction) rollback = SafeDatabaseError.invariant('literature_lifecycle_unsettled', 'rollback');} catch (cause) {rollback = SafeDatabaseError.sql('rollback', cause);}
  const error = new LifecycleFailure(phase, problem, {state: rollback === null ? 'rolledBack' : 'unknown'}); error.rollbackError = rollback; return {value: {Err: error}, unknown: rollback !== null};
}
