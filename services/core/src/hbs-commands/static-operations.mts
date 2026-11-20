import {isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
// Original hbs_commands/static_operations.rs. SQL/postcommit lookup finishes and releases its DB guard before notify.
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {AppStore} from '../storage/app-store.mts';
import * as hbsStorage from '../hbs-storage.mts';
import {message} from '../hbs-storage/boundary.mts';
import {get} from '../structured-resources.mts';
export async function commit(store: AppStore, kind: string, resourceId: string, request: hbsStorage.Commit): Promise<JsonValue> {
  let db; try {db = await store.connection();} catch (cause) {throw message(cause);} let result: JsonValue, paper: string | null;
  try {result = await hbsStorage.commit(store.generationPolicySource() ?? null, store.paperReadingSource() ?? null, db.raw, kind, resourceId, request); try {paper = kind === 'structured' ? (await get(db.raw, resourceId)).paperId : null;} catch (cause) {throw message(cause);}} finally {await db.close();}
  if (kind === 'structured' && isJsonObject(result) && result.type === 'receipt') store.notifyStructuredResourceChanged(resourceId, paper ?? undefined);
  return result;
}
