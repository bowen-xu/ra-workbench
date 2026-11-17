import type {DataCall} from '@research-assistant/workbench-backend-sdk/data';
import type {AcceptedDataResource} from '../../runtime-plugins/data.mts';
import type {Connection} from '../../storage/connection.mts';
import {executeWrite, failure, prepareStatement, validateResult} from '../plugin-resources.mts';
import type {Statement} from '../plugin-resources.mts';
/** Prepared accepted bytes stay owned until the caller's original transaction completes. */
export class PreparedDataWrite {
  private constructor(private readonly connection: Connection, private readonly statement: Statement,
    private readonly resource: AcceptedDataResource, private readonly call: DataCall) {}
  static async prepareIn(connection: Connection, resource: AcceptedDataResource, call: DataCall): Promise<PreparedDataWrite> {
    return new PreparedDataWrite(connection, await prepareStatement(connection, resource, call, 'write', true), resource, call);
  }
  async execute(): Promise<bigint> {
    if (!this.connection.inTransaction) {
      const error = failure(this.resource, 'validate', 'plugin_data_call_invalid', '数据操作的名称、版本、参数或读写种类与已授予契约不符。');
      error.safeCause = 'caller_transaction_missing'; throw error;
    }
    const result = await executeWrite(this.statement, this.resource, this.call); validateResult(this.resource, result);
    if (result.kind !== 'affected') throw new Error('fixed write only returns affected rows'); return result.value;
  }
  close(): Promise<void> {return this.statement.finalize();}
}
