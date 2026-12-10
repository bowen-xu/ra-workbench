// Core HBS test helpers for note/text commit and preservation.
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {Flow} from '../../../src/ai/structured-resource-validation/flow.mts';
import {BoundaryError} from '../../../src/hbs-storage/boundary.mts';
import {commitCore, type Commit} from '../../../src/hbs-storage/index.mts';
import * as preservation from '../../../src/hbs-storage/preservation.mts';
import type {Connection} from './fixture.mts';

const staticError = (value: unknown): value is string | Error => typeof value === 'string' || value instanceof Error;
function rethrowStatic(cause: string | Error): never {throw typeof cause === 'string' ? new Error(cause) : cause;}
async function staticBoundary<T>(operation: () => Promise<T>): Promise<T> {
  try {return await operation();} catch (error) {
    if (BoundaryError.isStatic(error, staticError)) rethrowStatic(error.intoStatic());
    if (Flow.isStatic(error, staticError)) rethrowStatic(error.intoStatic());
    throw error;
  }
}
export function commit(db: Connection, kind: string, id: string, request: Commit): Promise<JsonValue> {return staticBoundary(() => commitCore(db, kind, id, request, true));}
export function preservationRead(db: Connection, kind: string, id: string): Promise<JsonValue> {return staticBoundary(() => preservation.readCore(db, kind, id));}
export function preservationSave(db: Connection, kind: string, id: string, checkpoint: JsonValue): Promise<JsonValue> {return staticBoundary(() => preservation.saveCore(db, kind, id, checkpoint, true));}
