// Exact Waiting reader from core/data_interface/sql_immediate/writing_source_tests.rs.
import type {ContextText} from '@research-assistant/agent-core/submission';
import type {Connection} from '../../services/core/src/storage/connection.mts';
import {WritingContextReader,type WritingContextRequest} from '../../services/core/src/agent/writing-context.mts';
import {Flow} from '../../services/core/src/ai/structured-resource-validation/flow.mts';
export class Waiting extends WritingContextReader {
 async selected(_db: Connection,_root: string,request: WritingContextRequest): Promise<readonly ContextText[]> {
  throw Flow.need({kind:'context',input:{phase:'validate',request}});
 }
 async currentFile(_db: Connection,_root: string,manuscriptId: string,relativePath: string): Promise<readonly ContextText[]> {
  throw Flow.need({kind:'context',input:{phase:'currentFile',manuscriptId,relativePath,rows:{rows:[]}}});
 }
}
