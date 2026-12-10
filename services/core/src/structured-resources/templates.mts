// Original templates.rs. Idempotent template creation retained for Agent text-tools structured write.
import {randomUUID} from 'node:crypto';
import {rustTrim} from '@research-assistant/agent-core/primitives';
import type {Connection} from '../storage/connection.mts';
import {OwnedTransaction} from '../hbs-storage/boundary.mts';
import {Error} from './index.mts';
import type {Resource} from './model.mts';
import * as repository from './repository.mts';
import {SQL} from './original-sql.mts';
import {optional, execute, text, optionalText} from './sql-values.mts';
export async function createTemplate(db: Connection, title: string, request: string, conversation: string | null): Promise<Resource> {
  if (rustTrim(title) === '' || [...title].length > 120 || rustTrim(request) === '' || Buffer.byteLength(request) > 200) throw new Error('Invalid', '模板名称或创建请求无效');
  const prior = await optional(db, SQL['templates.rs']![0]!, [request], row => [text(row, 0), optionalText(row, 1)] as const);
  if (prior !== null) {if (prior[1] !== conversation) throw new Error('Invalid', '创建请求不属于当前对话'); return repository.getHeader(db, prior[0]);}
  let tx; try {tx = await OwnedTransaction.beginUnchecked(db);} catch (cause) {throw Error.fromDatabase(cause);} const id = randomUUID();
  try {await execute(db, SQL['templates.rs']![1]!, [id, rustTrim(title)]); await execute(db, SQL['templates.rs']![2]!, [request, id, conversation]); try {await tx.commit();} catch (cause) {throw Error.fromDatabase(cause);}} finally {await tx[Symbol.asyncDispose]();}
  return repository.getHeader(db, id);
}
export function ensurePaperTemplate(db: Connection, paper: string): Promise<Resource> {return repository.findByPaper(db, paper, 'readingTemplate');}
