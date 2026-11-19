// Original core/ai/word_explanation_repository.rs. Versioned reading aids retain their own lifecycle.
import {createHash} from 'node:crypto';
import {isJsonObject} from '@research-assistant/agent-core/primitives';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Connection} from '../storage/connection.mts';
import type {AppStore} from '../storage/app-store.mts';
import {AiError, AiCommandError} from './error.mts';
import {field, parseJson, stringifyJson, text as rowText, type SqlRow} from './sql-values.mts';
const trim = (value: string): string => value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
function text(value: JsonValue | undefined, key: string, limit: number, empty: boolean): boolean {const part = field(value, key); return typeof part === 'string' && [...part].length <= limit && (empty || trim(part) !== '');}
const invalid = (): AiError => new AiError('InvalidInput', '词义解释或来源位置无效。');
function validate(draft: JsonValue): readonly [string, string] {
  const attachment = field(draft, 'attachmentId'), hash = field(draft, 'contentSha256'), context = field(draft, 'context'), explanation = field(draft, 'explanation'), segments = field(draft, 'segments');
  if (typeof attachment !== 'string' || typeof hash !== 'string' || !Array.isArray(segments)) throw invalid();
  if (attachment === '' || Buffer.byteLength(attachment) > 128 || !/^[0-9a-f]{64}$/.test(hash) || !text(context, 'word', 100, false) || !text(context, 'before', 600, true) || !text(context, 'after', 600, true)
    || !text(explanation, 'translation', 120, false) || !text(explanation, 'explanation', 1000, false) || !text(explanation, 'providerId', 240, false) || !text(explanation, 'modelId', 240, false)
    || field(explanation, 'modelRevision') !== undefined && !text(explanation, 'modelRevision', 240, true) || segments.length === 0 || segments.length > 2
    || segments.some(segment => {
      const page = field(segment, 'pageIndex'), rects = field(segment, 'rects');
      if ((typeof page !== 'bigint' && (typeof page !== 'number' || !Number.isInteger(page))) || Number(page) < 0 || Number(page) > 100000 || !Array.isArray(rects)) return true;
      return !text(segment, 'text', 100, false) || !text(segment, 'prefix', 64, true) || !text(segment, 'suffix', 64, true) || rects.length === 0 || rects.length > 16 || rects.some(rect => {
        const values = ['x', 'y', 'width', 'height'].map(key => field(rect, key));
        if (values.some(value => typeof value !== 'number' && typeof value !== 'bigint' || !Number.isFinite(Number(value)) || Number(value) < 0 || Number(value) > 1)) return true;
        const [x, y, width, height] = values.map(Number); if(x===undefined||y===undefined||width===undefined||height===undefined)return true; return width <= 0 || height <= 0 || x + width > 1.001 || y + height > 1.001;
      });
    })) throw invalid();
  try {if (Buffer.byteLength(stringifyJson(draft)) > 20_000) throw invalid();} catch {throw invalid();}
  return [attachment, hash];
}
export async function save(connection: Connection, draft: JsonValue): Promise<JsonValue> {
  if(!isJsonObject(draft))throw invalid();
  const [attachment, hash] = validate(draft), current = await connection.get('select content_sha256 from attachments where id = ?1', [attachment]) as SqlRow | undefined;
  if (current === undefined || rowText(current, 'content_sha256') !== hash) throw new AiError('InvalidInput', 'PDF 版本已改变，未将解释保存到其他附件。');
  const id = createHash('sha256').update(`${attachment}:${hash}:${stringifyJson(field(draft, 'segments') ?? null)}`).digest('hex');
  const result: JsonValue = {...draft, id};
  await connection.run("insert into word_explanations(id, attachment_id, content_sha256, payload_json, updated_at) values(?1,?2,?3,?4,strftime('%Y-%m-%dT%H:%M:%fZ','now')) on conflict(id) do update set payload_json=excluded.payload_json, updated_at=excluded.updated_at", [id, attachment, hash, stringifyJson(result)]); return result;
}
export async function list(connection: Connection, attachment: string, hash: string): Promise<JsonValue[]> {
  const rows = await connection.all('select payload_json from word_explanations where attachment_id=?1 and content_sha256=?2 order by updated_at,id', [attachment, hash]) as SqlRow[];
  return rows.map(row => {let value: JsonValue; try {value = parseJson(rowText(row, 'payload_json'));} catch {throw new AiError('InvalidInput', '已保存词义解释格式无效。');} validate(value); return value;});
}
async function command<T>(operation: () => Promise<T>): Promise<T> {
  try {return await operation();} catch (cause) {throw AiCommandError.from(cause instanceof AiError ? cause : AiError.fromDatabase(cause instanceof Error ? cause : new Error(String(cause))));}
}
export function saveWordExplanation(store: AppStore, draft: JsonValue): Promise<JsonValue> {return command(() => store.blocking(owner => owner.query(db => save(db, draft))));}
export function listWordExplanations(store: AppStore, attachmentId: string, contentSha256: string): Promise<JsonValue[]> {
  return command(async () => {if (Buffer.byteLength(attachmentId) > 128 || Buffer.byteLength(contentSha256) !== 64) throw new AiError('InvalidInput', '附件身份无效。'); return store.blocking(owner => owner.query(db => list(db, attachmentId, contentSha256)));});
}
export function deleteWordExplanation(store: AppStore, id: string, attachmentId: string, contentSha256: string): Promise<void> {
  return command(async () => {
    if (Buffer.byteLength(id) !== 64 || attachmentId === '' || Buffer.byteLength(attachmentId) > 128 || Buffer.byteLength(contentSha256) !== 64) throw new AiError('InvalidInput', '词义解释身份无效。');
    await store.blocking(owner => owner.query(async db => {await db.run('delete from word_explanations where id=?1 and attachment_id=?2 and content_sha256=?3', [id, attachmentId, contentSha256]);}));
  });
}
