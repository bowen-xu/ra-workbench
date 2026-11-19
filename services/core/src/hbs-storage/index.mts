// Original core/hbs_storage.rs, c54f796: sole durable receipt/CAS transaction owner.
import {createHash} from 'node:crypto';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {encodeJsonValue, encodeCanonicalJsonValue, decodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {toI64} from '@research-assistant/workbench-backend-sdk/integers';
import type {Connection} from '../storage/connection.mts';
import type {GenerationPolicySource} from '../ai/generation-policy.mts';
import type {PaperReadingSource} from '../ai/paper-reading-source.mts';
import type {StructuredPolicy} from '../ai/structured-resource-validation.mts';
import {Failure, Flow} from '../ai/structured-resource-validation/flow.mts';
import * as noteHbs from '../notes/hbs.mts';
import * as structuredHbs from '../structured-resources/hbs.mts';
import {BoundaryError, StaticHbsSources, OwnedTransaction, failure, settle, confirm, message, type HbsSources, type Outcome} from './boundary.mts';
export * as boundary from './boundary.mts'; export * as preservation from './preservation.mts';
export interface Commit {readonly id: string; readonly expectedVersion: bigint; readonly saved: JsonValue; readonly baseline: JsonValue}
const commitSchema = defineSerde<Commit>({kind: 'struct', denyUnknown: true, fields: {id: {shape: {kind: 'string'}}, expectedVersion: {shape: {kind: 'i64'}}, saved: {shape: {kind: 'json'}}, baseline: {shape: {kind: 'json'}}}});
const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);
/** Original struct field sequence; serde_json::Value maps inside fields have UTF-8 key order. */
export const CommitSerde = {...commitSchema, encode(value: Commit): Uint8Array {
  commitSchema.encode(value);
  return new TextEncoder().encode(`{"id":${text(encodeJsonValue(value.id))},"expectedVersion":${text(encodeJsonValue(value.expectedVersion))},"saved":${text(encodeCanonicalJsonValue(value.saved))},"baseline":${text(encodeCanonicalJsonValue(value.baseline))}}`);
}};
export function parse(raw: string): JsonValue {return decodeJsonValue(new TextEncoder().encode(raw));}
export function stringify(value: JsonValue): string {return text(encodeCanonicalJsonValue(value));}
export function field(value: JsonValue, key: string): JsonValue | undefined {return value !== null && typeof value === 'object' && !Array.isArray(value) ? value[key] : undefined;}
export async function read(db: Connection, kind: string, id: string): Promise<JsonValue> {
  if (kind === 'note') return noteHbs.read(db, id);
  if (kind === 'structured') return structuredHbs.read(db, id);
  if (kind !== 'text') throw new Error('MODEL_INVALID_KIND：未知文档类型');
  const row = await db.get('select revision,content,baseline from hbs_text_documents where id=?1', [id]) as Record<string, unknown> | undefined;
  if (row === undefined) throw new Error('Query returned no rows');
  if ((typeof row.revision !== 'number' && typeof row.revision !== 'bigint') || typeof row.content !== 'string' || typeof row.baseline !== 'string') throw new Error('Invalid column type');
  return {version: toI64(row.revision), saved: row.content, baseline: row.baseline};
}
export async function commit(policy: GenerationPolicySource | null, reading: PaperReadingSource | null, db: Connection, kind: string, id: string, request: Commit): Promise<JsonValue> {
  try {return await commitWith(new StaticHbsSources(policy, reading), db, kind, id, request);} catch (error) {if (BoundaryError.isStatic(error, (value): value is string => typeof value === 'string')) throw new Error(error.intoStatic()); throw error;}
}
export async function readFailure(db: Connection, kind: string, id: string): Promise<JsonValue> {
  if (kind === 'structured') return structuredHbs.readFailure(db, id);
  try {return await read(db, kind, id);} catch (error) {throw Failure.original(message(error));}
}
export async function commitWith<P, Policy extends StructuredPolicy<P>>(sources: HbsSources<P, Policy>, db: Connection, kind: string, id: string, request: Commit): Promise<JsonValue> {
  if (request.id.length === 0 || Buffer.byteLength(request.id) > 256 || request.expectedVersion < 0n) throw failure(Failure.original('MODEL_INVALID_REQUEST：请求身份或版本无效'), 'read', 'notStarted');
  let fingerprint: string;
  try {fingerprint = createHash('sha256').update(CommitSerde.encode(request)).digest('hex');} catch (error) {throw failure(Failure.original(message(error)), 'read', 'notStarted');}
  const explicit = sources.explicitSettlement(); let tx: OwnedTransaction;
  try {tx = await OwnedTransaction.begin(db);} catch (error) {throw failure(Failure.sql(message(error), 'begin', error), 'begin', 'notStarted');}
  let phase = 'receipt', result: Outcome<JsonValue, Flow<string, P>>, shouldCommit = false;
  try {
    const value = await (async (): Promise<readonly [JsonValue, boolean]> => {
      let old: Record<string, unknown> | undefined;
      try {old = await db.get('select fingerprint,result_json from hbs_commit_receipts where kind=?1 and resource_id=?2 and request_id=?3', [kind, id, request.id]) as Record<string, unknown> | undefined;} catch (error) {throw Flow.fail(Failure.sql(message(error), 'receipt', error));}
      if (old !== undefined) {
        if (old.fingerprint !== fingerprint) throw Flow.original('MODEL_REQUEST_ID_REUSED：请求身份不能更改内容');
        try {if (typeof old.result_json !== 'string') throw new Error('Invalid column type'); return [parse(old.result_json), false];} catch (error) {throw Flow.original(message(error));}
      }
      phase = 'read'; let current: JsonValue;
      try {current = await readFailure(db, kind, id);} catch (error) {if (error instanceof Failure) throw Flow.fail(error); throw error;}
      const version = field(current, 'version');
      if ((typeof version !== 'number' && typeof version !== 'bigint') || toI64(version) !== request.expectedVersion) return [{type: 'conflict', requestId: request.id, snapshot: current, code: 'MODEL_VERSION_CONFLICT'}, false];
      let snapshot: JsonValue;
      if (kind === 'note') {try {snapshot = await noteHbs.commit(db, id, request.expectedVersion, structuredClone(request.saved), structuredClone(request.baseline));} catch (error) {throw Flow.original(message(error));}}
      else if (kind === 'structured') {phase = 'sources'; await structuredHbs.prepareValidationSources(sources, db, id); phase = 'validation'; snapshot = await structuredHbs.commitWith(sources, db, id, request.expectedVersion, structuredClone(request.saved), structuredClone(request.baseline));}
      else if (kind === 'text') {
        if (typeof request.saved !== 'string') throw Flow.original('MODEL_INVALID_DOCUMENT：文本正文无效');
        if (typeof request.baseline !== 'string') throw Flow.original('MODEL_INVALID_DOCUMENT：文本基线无效');
        phase = 'write';
        try {await db.run('update hbs_text_documents set revision=revision+1,content=?2,baseline=?3 where id=?1 and revision=?4', [id, request.saved, request.baseline, request.expectedVersion]);} catch (error) {throw Flow.fail(Failure.sql(message(error), 'write', error));}
        try {snapshot = await readFailure(db, kind, id);} catch (error) {if (error instanceof Failure) throw Flow.fail(error); throw error;}
      } else throw Flow.original('MODEL_INVALID_KIND：未知文档类型');
      const receipt = {type: 'receipt', requestId: request.id, snapshot}; phase = 'receipt';
      try {await db.run('insert into hbs_commit_receipts(kind,resource_id,request_id,fingerprint,result_json) values(?1,?2,?3,?4,?5)', [kind, id, request.id, fingerprint, stringify(receipt)]);} catch (error) {throw Flow.fail(Failure.sql(message(error), 'receipt', error));}
      return [receipt, true];
    })();
    result = {ok: true, value: value[0]}; shouldCommit = value[1];
  } catch (error) {
    if (!(error instanceof Flow)) {await tx[Symbol.asyncDispose](); throw error;}
    result = {ok: false, error};
  }
  return confirm(db, await settle(tx, result, phase, explicit, shouldCommit), explicit);
}
