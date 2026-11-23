import {isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
// Original core/hbs_storage/preservation.rs, c54f796: S′ is committed independently of S/B acceptance.
import {defineSerde, readShape, writeShape, type JsonOption} from '@research-assistant/workbench-backend-sdk/serde';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {toI64} from '@research-assistant/workbench-backend-sdk/integers';
import type {Connection} from '../storage/connection.mts';
import type {GenerationPolicySource} from '../ai/generation-policy.mts';
import type {PaperReadingSource} from '../ai/paper-reading-source.mts';
import type {StructuredPolicy} from '../ai/structured-resource-validation.mts';
import {Failure, Flow} from '../ai/structured-resource-validation/flow.mts';
import {NoteDocumentSerde, type NoteDocument} from '../notes/model.mts';
import {validateDocument} from '../notes/document-validation.mts';
import {legacyHbsCheckpoint} from '../agent/text-tools/note-review/index.mts';
import * as structuredHbs from '../structured-resources/hbs.mts';
import {read as readAuthority, readFailure, parse, stringify, field} from './index.mts';
import {BoundaryError, StaticHbsSources, OwnedTransaction, failure, settle, confirm, readResult, message, type HbsSources, type Outcome} from './boundary.mts';
interface Observed {readonly version: bigint; readonly saved: JsonValue; readonly baseline: JsonValue}
interface Checkpoint {readonly format: number; readonly kind: string; readonly observed: Observed; readonly content: JsonValue; readonly ancestor: JsonValue; readonly reviewAncestor: JsonOption; readonly baselineAncestor: JsonValue; readonly ordinary: readonly JsonValue[]}
const optionalDocument = {kind: 'custom', read(value: unknown): JsonOption {return {some: readShape({kind: 'json'}, value) as JsonValue};}, write(value: unknown): JsonValue {if (value === null || typeof value !== 'object' || !('some' in value)) throw new Error('present document expected'); return writeShape({kind: 'json'}, value.some);}} as const;
export const CheckpointSerde = defineSerde<Checkpoint>({kind: 'struct', denyUnknown: true, fields: {
  format: {shape: {kind: 'u8'}}, kind: {shape: {kind: 'string'}}, observed: {shape: {kind: 'struct', denyUnknown: true, fields: {version: {shape: {kind: 'i64'}}, saved: {shape: {kind: 'json'}}, baseline: {shape: {kind: 'json'}}}}},
  content: {shape: {kind: 'json'}}, ancestor: {shape: {kind: 'json'}}, reviewAncestor: {shape: optionalDocument, default: null, skipNone: true}, baselineAncestor: {shape: {kind: 'json'}}, ordinary: {shape: {kind: 'array', item: {kind: 'json'}}},
}});
export async function validateWith<P, Policy extends StructuredPolicy<P>>(sources: HbsSources<P, Policy>, db: Connection, kind: string, id: string, value: JsonValue): Promise<JsonValue> {
  let checkpoint: Checkpoint;
  try {checkpoint = readShape(CheckpointSerde.shape, value) as Checkpoint;} catch (error) {throw Flow.original(`MODEL_RECOVERY_INVALID：${message(error)}`);}
  if (checkpoint.format !== 1 || checkpoint.kind !== kind || checkpoint.observed.version < 0n) throw Flow.original('MODEL_RECOVERY_INVALID：身份或修订无效');
  const documents = [checkpoint.content, checkpoint.ancestor, checkpoint.baselineAncestor, checkpoint.observed.saved, checkpoint.observed.baseline, ...(checkpoint.reviewAncestor === null ? [] : [checkpoint.reviewAncestor.some])];
  for (const documentValue of documents) {
    if (kind === 'text' && typeof documentValue === 'string') continue;
    if (kind === 'note') {
      let document: NoteDocument; try {document = readShape(NoteDocumentSerde.shape, documentValue) as NoteDocument;} catch (error) {throw Flow.original(`MODEL_RECOVERY_INVALID：${message(error)}`);}
      if (document.pageId !== id) throw Flow.original('MODEL_RECOVERY_INVALID：不能跨页面恢复');
      try {validateDocument(document);} catch (error) {throw Flow.original(`MODEL_RECOVERY_INVALID：${message(error)}`);}
    } else if (kind === 'structured') {await structuredHbs.prepareValidationSources(sources, db, id); await structuredHbs.validatePreservedWith(sources, db, id, documentValue);}
    else throw Flow.original('MODEL_RECOVERY_INVALID：正文类型无效');
  }
  for (const change of checkpoint.ordinary) if (!isJsonObject(change) || typeof change.id !== 'string' || !Array.isArray(change.path) || !Array.isArray(change.beforePath)) throw Flow.original('MODEL_RECOVERY_INVALID：普通输入投影范围无效');
  try {return writeShape(CheckpointSerde.shape, checkpoint);} catch (error) {throw Flow.original(message(error));}
}
export async function read(policy: GenerationPolicySource | null, reading: PaperReadingSource | null, db: Connection, kind: string, id: string): Promise<JsonValue> {
  try {return await readWith(new StaticHbsSources(policy, reading), db, kind, id);} catch (error) {if (BoundaryError.isStatic(error, (value): value is string => typeof value === 'string')) throw new Error(error.intoStatic()); throw error;}
}
export async function readWith<P, Policy extends StructuredPolicy<P>>(sources: HbsSources<P, Policy>, db: Connection, kind: string, id: string): Promise<JsonValue> {
  let phase = 'read', result: Outcome<JsonValue, Flow<string, P>>;
  try {
    try {await readFailure(db, kind, id);} catch (error) {if (error instanceof Failure) throw Flow.fail(error); throw error;}
    let row: Record<string, unknown> | undefined;
    try {row = await db.get('select checkpoint_json from hbs_preservations where kind=?1 and resource_id=?2', [kind, id]) as Record<string, unknown> | undefined;} catch (error) {throw Flow.fail(Failure.sql(message(error), 'read', error));}
    let value: JsonValue | undefined;
    if (row !== undefined) {phase = 'validation'; try {if (typeof row.checkpoint_json !== 'string') throw new Error('Invalid column type'); value = parse(row.checkpoint_json);} catch (error) {throw Flow.original(`MODEL_RECOVERY_INVALID：${message(error)}`);}}
    if (value !== undefined) result = {ok: true, value: await validateWith(sources, db, kind, id, value)};
    else {
      let legacy: JsonValue | null = null;
      if (kind === 'note') {try {legacy = await legacyHbsCheckpoint(db, id);} catch (error) {throw Flow.original(message(error));}}
      if (legacy !== null) {phase = 'validation'; result = {ok: true, value: await validateWith(sources, db, kind, id, legacy)};}
      else result = {ok: true, value: null};
    }
  } catch (error) {if (!(error instanceof Flow)) throw error; result = {ok: false, error};}
  return readResult(db, result, phase);
}
export async function save(policy: GenerationPolicySource | null, reading: PaperReadingSource | null, db: Connection, kind: string, id: string, value: JsonValue): Promise<JsonValue> {
  try {return await saveWith(new StaticHbsSources(policy, reading), db, kind, id, value);} catch (error) {if (BoundaryError.isStatic(error, (value): value is string => typeof value === 'string')) throw new Error(error.intoStatic()); throw error;}
}
export async function saveWith<P, Policy extends StructuredPolicy<P>>(sources: HbsSources<P, Policy>, db: Connection, kind: string, id: string, value: JsonValue): Promise<JsonValue> {
  const explicit = sources.explicitSettlement(); let tx: OwnedTransaction;
  try {tx = await OwnedTransaction.begin(db);} catch (error) {throw failure(Failure.sql(message(error), 'begin', error), 'begin', 'notStarted');}
  let phase = 'read', result: Outcome<JsonValue, Flow<string, P>>;
  try {
    try {await readFailure(db, kind, id);} catch (error) {if (error instanceof Failure) throw Flow.fail(error); throw error;}
    phase = 'validation'; const checkpoint = await validateWith(sources, db, kind, id, value), raw = stringify(checkpoint); phase = 'write';
    try {
      await db.run("insert into hbs_preservations(kind,resource_id,checkpoint_json) values(?1,?2,?3) on conflict(kind,resource_id) do update set checkpoint_json=excluded.checkpoint_json,revision=hbs_preservations.revision+1,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')", [kind, id, raw]);
      await db.run('delete from hbs_preservation_assets where kind=?1 and resource_id=?2', [kind, id]);
      if (kind === 'note') await db.run("insert into hbs_preservation_assets(kind,resource_id,content_sha256) select ?1,?2,cast(value as text) from json_tree(?3) where key='assetId' group by value", [kind, id, raw]);
    } catch (error) {throw Flow.fail(Failure.sql(message(error), 'write', error));}
    let revision: bigint;
    try {
      const row = await db.get('select revision from hbs_preservations where kind=?1 and resource_id=?2', [kind, id]) as Record<string, unknown> | undefined;
      if (row === undefined || typeof row.revision !== 'bigint' && typeof row.revision !== 'number') throw new Error('Invalid column type');
      revision = toI64(row.revision);
    } catch (error) {throw Flow.fail(Failure.sql(message(error), 'read', error));}
    result = {ok: true, value: {revision}};
  } catch (error) {if (!(error instanceof Flow)) {await tx[Symbol.asyncDispose](); throw error;} result = {ok: false, error};}
  return confirm(db, await settle(tx, result, phase, explicit, true), explicit);
}
/** Original test-only clear entry, never implicit on save/read. */
export async function clear(db: Connection, kind: string, id: string): Promise<JsonValue> {await readAuthority(db, kind, id); await db.run('delete from hbs_preservations where kind=?1 and resource_id=?2', [kind, id]); return {cleared: true};}
