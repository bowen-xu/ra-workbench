// Original literature_nal_query/error.rs, Workbench c54f796. Wire DTOs remain unique frozen producers.
import type {PluginDataError} from '../../data-interface/plugin-resources.mts';
import type {SafeDatabaseError} from '../native/safe-database-error.mts';
import {writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {QueryFailureSerde} from './error.wire.mts';
import type {QueryOutcome, QueryCause as WireQueryCause} from './error.wire.mts';
export type {QueryOutcome} from './error.wire.mts';
export {QueryCauseSerde, QueryOutcomeSerde, QueryFailureSerde} from './error.wire.mts';

export type QueryCause = Exclude<WireQueryCause, {kind: 'data'} | {kind: 'database'}>
  | {kind: 'data'; diagnostic: PluginDataError} | {kind: 'database'; diagnostic: SafeDatabaseError};

export function causeMessage(cause: QueryCause): string {
  switch (cause.kind) {
    case 'conflict': return 'nal_query_cas_conflict';
    case 'invalidStructure': return '关系数据结构无效';
    case 'data': return `${cause.diagnostic}: ${cause.diagnostic.safeCause}`;
    case 'database': return String(cause.diagnostic);
  }
}

export class QueryFailure extends Error {
  constructor(override readonly cause: QueryCause, readonly outcome: QueryOutcome,
    readonly rollbackError: SafeDatabaseError | null = null) {
    super((cause.kind === 'conflict' && outcome.status === 'rolledBack' ? '查询集合已变化，请重试'
      : outcome.status === 'unknown' ? '查询集合提交或回滚结果未知，禁止自动重试。' : causeMessage(cause))
      + (rollbackError === null ? '' : ` / rollback: ${rollbackError}`));
  }
  override toString(): string {return this.message;}
  toJSON(): JsonValue {
    return writeShape(QueryFailureSerde.shape, {cause: this.cause, outcome: this.outcome, rollbackError: this.rollbackError});
  }
}
