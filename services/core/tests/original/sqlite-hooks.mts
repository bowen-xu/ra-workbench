import type {Connection} from '../../src/storage/connection.mts';
import {WorkerConnection} from '../../src/storage/native-sqlite/worker-connection.mts';
import type {AuthorizerContext, UpdateAction} from '../../src/storage/native-sqlite/types.mts';

/** Test-only spelling of the archived rusqlite 0.37.0 public hook contract.
 * This decodes actual SQLite callbacks; it does not predict statement effects.
 * See docs/references/rusqlite-rusqlite.md for the pinned API and license. */
export const Authorization = {Allow: 'allow', Deny: 'deny', Ignore: 'ignore'} as const;
export type Authorization = typeof Authorization[keyof typeof Authorization];
export type TransactionOperation = 'Begin' | 'Release' | 'Rollback' | 'Unknown';
export type AuthAction =
  | {readonly kind: 'Unknown'; readonly code: number; readonly arg1: string | null; readonly arg2: string | null}
  | {readonly kind: 'CreateIndex' | 'CreateTempIndex' | 'DropIndex' | 'DropTempIndex'; readonly indexName: string; readonly tableName: string}
  | {readonly kind: 'CreateTable' | 'CreateTempTable' | 'Delete' | 'DropTable' | 'DropTempTable' | 'Insert' | 'Analyze'; readonly tableName: string}
  | {readonly kind: 'CreateTrigger' | 'CreateTempTrigger' | 'DropTrigger' | 'DropTempTrigger'; readonly triggerName: string; readonly tableName: string}
  | {readonly kind: 'CreateView' | 'CreateTempView' | 'DropView' | 'DropTempView'; readonly viewName: string}
  | {readonly kind: 'Pragma'; readonly pragmaName: string; readonly pragmaValue: string | null}
  | {readonly kind: 'Read' | 'Update'; readonly tableName: string; readonly columnName: string}
  | {readonly kind: 'Select' | 'Recursive'}
  | {readonly kind: 'Transaction'; readonly operation: TransactionOperation}
  | {readonly kind: 'Attach'; readonly filename: string}
  | {readonly kind: 'Detach'; readonly databaseName: string}
  | {readonly kind: 'AlterTable'; readonly databaseName: string; readonly tableName: string}
  | {readonly kind: 'Reindex'; readonly indexName: string}
  | {readonly kind: 'CreateVtable' | 'DropVtable'; readonly tableName: string; readonly moduleName: string}
  | {readonly kind: 'Function'; readonly functionName: string}
  | {readonly kind: 'Savepoint'; readonly operation: TransactionOperation; readonly savepointName: string};
export interface AuthContext {readonly action: AuthAction; readonly databaseName: string | null; readonly accessor: string | null}

function transaction(value: string): TransactionOperation {
  // The original API deliberately has no Commit variant.
  return value === 'BEGIN' ? 'Begin' : value === 'RELEASE' ? 'Release' : value === 'ROLLBACK' ? 'Rollback' : 'Unknown';
}
function action(context: AuthorizerContext): AuthAction {
  const {code, argument1: first, argument2: second} = context;
  const unknown: AuthAction = {kind: 'Unknown', code, arg1: first, arg2: second};
  switch (code) {
    case 1: case 3: case 10: case 12:
      return first === null || second === null ? unknown : {kind: code === 1 ? 'CreateIndex' : code === 3 ? 'CreateTempIndex' : code === 10 ? 'DropIndex' : 'DropTempIndex', indexName: first, tableName: second};
    case 2: case 4: case 11: case 13: case 18: case 28:
      return first === null ? unknown : {kind: code === 2 ? 'CreateTable' : code === 4 ? 'CreateTempTable' : code === 11 ? 'DropTable' : code === 13 ? 'DropTempTable' : code === 18 ? 'Insert' : 'Analyze', tableName: first};
    case 9: return first === null || second !== null ? unknown : {kind: 'Delete', tableName: first};
    case 5: case 7: case 14: case 16:
      return first === null || second === null ? unknown : {kind: code === 5 ? 'CreateTempTrigger' : code === 7 ? 'CreateTrigger' : code === 14 ? 'DropTempTrigger' : 'DropTrigger', triggerName: first, tableName: second};
    case 6: case 8: case 15: case 17:
      return first === null ? unknown : {kind: code === 6 ? 'CreateTempView' : code === 8 ? 'CreateView' : code === 15 ? 'DropTempView' : 'DropView', viewName: first};
    case 19: return first === null ? unknown : {kind: 'Pragma', pragmaName: first, pragmaValue: second};
    case 20: case 23: return first === null || second === null ? unknown : {kind: code === 20 ? 'Read' : 'Update', tableName: first, columnName: second};
    case 21: return {kind: 'Select'};
    case 22: return first === null ? unknown : {kind: 'Transaction', operation: transaction(first)};
    case 24: return first === null ? unknown : {kind: 'Attach', filename: first};
    case 25: return first === null ? unknown : {kind: 'Detach', databaseName: first};
    case 26: return first === null || second === null ? unknown : {kind: 'AlterTable', databaseName: first, tableName: second};
    case 27: return first === null ? unknown : {kind: 'Reindex', indexName: first};
    case 29: case 30: return first === null || second === null ? unknown : {kind: code === 29 ? 'CreateVtable' : 'DropVtable', tableName: first, moduleName: second};
    case 31: return second === null ? unknown : {kind: 'Function', functionName: second};
    case 32: return first === null || second === null ? unknown : {kind: 'Savepoint', operation: transaction(first), savepointName: second};
    case 33: return {kind: 'Recursive'};
    default: return unknown;
  }
}

type Scalar = (...args: never[]) => unknown;
export interface ScalarFlags {readonly utf8?: boolean; readonly deterministic?: boolean; readonly innocuous?: boolean; readonly directOnly?: boolean}
export interface OriginalSqlHooks {
  authorizer(callback: ((context: AuthContext) => Authorization | Promise<Authorization>) | null): void;
  commitHook(callback: (() => boolean | Promise<boolean>) | null): void;
  rollbackHook(callback: (() => void | Promise<void>) | null): void;
  updateHook(callback: ((action: UpdateAction, database: string, table: string, rowid: bigint) => void | Promise<void>) | null): void;
  createScalarFunction<F extends Scalar>(name: string, arity: number, flags: ScalarFlags, callback: F): void;
}

/** Require the real selected hook-capable adapter; never cast a policy-only
 * compatibility connection into a callback implementation. */
export function originalSql(connection: Connection): OriginalSqlHooks {
  if (!(connection instanceof WorkerConnection)) throw new Error('ORIGINAL_SQL_HOOKS_REQUIRE_WORKER_CONNECTION');
  return {
    authorizer: callback => {connection.authorizer(callback === null ? null : context => callback({action: action(context), databaseName: context.database, accessor: context.accessor}));},
    commitHook: callback => {connection.commitHook(callback);},
    rollbackHook: callback => {connection.rollbackHook(callback);},
    updateHook: callback => {connection.updateHook(callback);},
    createScalarFunction: (name, arity, flags, callback) => {
      if (!Number.isSafeInteger(arity) || arity < -1) throw new RangeError('ORIGINAL_SQL_FUNCTION_ARITY_INVALID');
      const options = {...flags, directOnly: flags.directOnly ?? false, varargs: arity === -1};
      connection.asyncFunction(name, options, arity === -1 ? 0 : arity, callback);
    },
  };
}
