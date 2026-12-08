/** HISTORICAL TEST ORACLE ONLY; never imported by product code.
 * Read/validate/preflight copied from Workbench d9cb5a1f4042769f4b290abbcb331f6a8e437ea0
 * src/ai/word-explanation-repository.mts SHA256
 * 3ddd161d8d27b2516e185228ded4417c8b3d1fe2e420d92d8d07992dd3594467.
 * Only its reachable InvalidInput/Database error projection is retained here.
 * Keep this fixture when the production domain implementation retires; do not
 * restore that implementation merely to satisfy a historical comparison.
 */
import {isJsonObject} from '@research-assistant/agent-core/primitives';
import {decodeJsonValue,encodeCanonicalJsonValue,type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Connection} from '../../src/storage/connection.mts';
import type {AppStore} from '../../src/storage/app-store.mts';
type SqlRow=Record<string,unknown>;
export class LegacyWordListError extends Error {
  constructor(readonly kind:'InvalidInput'|'Database',detail?:string|Error){super(typeof detail==='string'?detail:'AI 运行数据保存失败',detail instanceof Error?{cause:detail}:undefined);}
  static fromDatabase(cause:Error):LegacyWordListError{return new LegacyWordListError('Database',cause);}
  toJSON():JsonValue{return {code:this.kind==='InvalidInput'?'invalid_input':'storage_error',message:this.kind==='InvalidInput'?this.message:'AI 运行数据保存失败，请重试；若持续失败请检查本地存储状态'};}
}
function field(value:JsonValue|undefined,key:string):JsonValue|undefined{return isJsonObject(value)?value[key]:undefined;}
function parseJson(value:string):JsonValue{return decodeJsonValue(new TextEncoder().encode(value));}
function stringifyJson(value:JsonValue):string{return new TextDecoder().decode(encodeCanonicalJsonValue(value));}
function rowText(row:SqlRow,key:string):string{const value=row[key];if(typeof value!=='string')throw LegacyWordListError.fromDatabase(new TypeError(`Invalid column type for ${key}: expected TEXT`));return value;}
const trim = (value: string): string => value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
function text(value: JsonValue | undefined, key: string, limit: number, empty: boolean): boolean {const part = field(value, key); return typeof part === 'string' && [...part].length <= limit && (empty || trim(part) !== '');}
const invalid = (): LegacyWordListError => new LegacyWordListError('InvalidInput', '词义解释或来源位置无效。');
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
async function list(connection: Connection, attachment: string, hash: string): Promise<JsonValue[]> {
  const rows = await connection.all('select payload_json from word_explanations where attachment_id=?1 and content_sha256=?2 order by updated_at,id', [attachment, hash]) as SqlRow[];
  return rows.map(row => {let value: JsonValue; try {value = parseJson(rowText(row, 'payload_json'));} catch {throw new LegacyWordListError('InvalidInput', '已保存词义解释格式无效。');} validate(value); return value;});
}

export async function listHistoricalWordExplanations(store:AppStore,attachmentId:string,contentSha256:string):Promise<JsonValue[]> {
  try {
    if(Buffer.byteLength(attachmentId)>128||Buffer.byteLength(contentSha256)!==64)throw new LegacyWordListError('InvalidInput','附件身份无效。');
    return await store.blocking(owner=>owner.query(db=>list(db,attachmentId,contentSha256)));
  }catch(cause){throw cause instanceof LegacyWordListError?cause:LegacyWordListError.fromDatabase(cause instanceof Error?cause:new Error(String(cause)));}
}
