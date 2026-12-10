// Original hbs_commands/static_operations.rs. SQL finishes and releases its DB guard before returning.
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {AppStore} from '../storage/app-store.mts';
import * as hbsStorage from '../hbs-storage.mts';
import {message} from '../hbs-storage/boundary.mts';
export async function commit(store: AppStore, kind: string, resourceId: string, request: hbsStorage.Commit): Promise<JsonValue> {
  let db; try {db = await store.connection();} catch (cause) {throw message(cause);}
  try {return await hbsStorage.commit(db.raw, kind, resourceId, request);} finally {await db.close();}
}
