/** Original core/structured_resources/hbs.rs::seed_with cfg(test), c54f796.
 * Seeds through the existing resource repository and commit owner; no parallel HBS rules.
 */
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Connection} from '../../../src/storage/connection.mts';
import {Flow, type Failure} from '../../../src/ai/structured-resource-validation/flow.mts';
import {OwnedTransaction, type HbsSources} from '../../../src/hbs-storage/boundary.mts';
import {commitWith, readFailure} from '../../../src/structured-resources/hbs.mts';
import * as repository from '../../../src/structured-resources/repository.mts';

export async function seedWith<P>(sources: HbsSources<P>, db: Connection, paper: string, value: JsonValue): Promise<[string, JsonValue]> {
  try {
    await db.run("insert into bibliographic_items(id,item_type,title,created_at,updated_at) values(?1,'journalArticle','HBS synthetic reading','now','now') on conflict(id) do nothing", [paper]);
  } catch (cause) {throw Flow.original(String(cause));}
  try {await repository.ensurePaperResources(db, paper);} catch (cause) {throw Flow.original(String(cause));}
  let resource;
  try {resource = await repository.findByPaper(db, paper, 'structuredReading');} catch (cause) {throw Flow.original(String(cause));}
  if (resource.content !== null) {
    let result: JsonValue;
    try {result = await readFailure(db, resource.id);} catch (cause) {throw Flow.fail(cause as Failure<string>);}
    return [resource.id, result];
  }
  let tx: OwnedTransaction;
  try {tx = await OwnedTransaction.begin(db);} catch (cause) {throw Flow.original(String(cause));}
  try {
    const result = await commitWith(sources, tx.connection, resource.id, resource.revision, structuredClone(value), value);
    try {await tx.commit();} catch (cause) {throw Flow.original(String(cause));}
    return [resource.id, result];
  } finally {await tx[Symbol.asyncDispose]();}
}
