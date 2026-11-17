// Original core/ai/run_history.rs. A fixed read capability borrows the existing connection.
import type {Connection} from '../storage/connection.mts';
import type {AiRun} from './model.mts';
import {AiError, AiCommandError} from './error.mts';
import {getRun} from './run-repository.mts';
import {text, type SqlRow} from './sql-values.mts';
export {AiCommandError};
export type {AiRun};
export class RunHistoryReader {
  constructor(private readonly connection: Connection) {}
  async latestForParent(taskKind: string, parentId: string): Promise<AiRun | null> {
    try {
      const row = await this.connection.get(`select r.id from ai_runs r where r.task_kind=?1
         and exists(select 1 from ai_scope_items s where s.run_id=r.id and s.parent_object_id=?2)
         order by r.created_at desc,r.rowid desc limit 1`, [taskKind, parentId]) as SqlRow | undefined;
      return row === undefined ? null : await getRun(this.connection, text(row, 'id'));
    } catch (cause) {throw AiCommandError.from(cause instanceof AiError ? cause : AiError.fromDatabase(cause instanceof Error ? cause : new Error(String(cause))));}
  }
}
