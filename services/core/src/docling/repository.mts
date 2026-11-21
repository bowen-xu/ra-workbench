import { randomUUID } from 'node:crypto';
import {decodeJsonValue, encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {toI64, toU64} from '@research-assistant/workbench-backend-sdk/integers';
import type { Connection } from '../storage/connection.mts';
import {columnText} from '../storage/sql-values.mts';
import { DoclingError } from './error.mts';
import type { DoclingParseRunDetail, DoclingParseRunSummary, DoclingSettings, DoclingSettingsDraft, JsonValue } from './model.mts';
import { validatedUrl } from './models.mts';

export interface ParsedDoclingResponse {
  itemId: string; attachmentId: string; contentSha256: string; serviceBaseUrl: string;
  doclingStatus: string; parseStatus: string; jsonContent: JsonValue | null; rawResponse: JsonValue;
  errorMessage: string | null; processingTimeSeconds: number | null;
}
interface SettingsRow {
  enabled: number | bigint; model_manifest_url: string; default_port: number | bigint; fallback_start_port: number | bigint;
  fallback_end_port: number | bigint; idle_shutdown_ms: number | bigint; request_timeout_ms: number | bigint; updated_at: string;
}
interface SummaryRow {
  id: string; item_id: string; attachment_id: string; content_sha256: string; service_base_url: string;
  docling_status: string; parse_status: string; error_message: string | null; processing_time_seconds: number | null;
  created_at: string; finished_at: string;
}
interface DetailRow extends SummaryRow { json_content: string | null; raw_response: string }
const SUMMARY_COLUMNS = `id, item_id, attachment_id, content_sha256, service_base_url,
  docling_status, parse_status, error_message, processing_time_seconds, created_at, finished_at`;
function databaseError(cause: unknown): never { throw new DoclingError('Database', String(cause), { cause }); }
function sqliteInteger(value: unknown): number | bigint {
  if (typeof value !== 'number' && typeof value !== 'bigint') throw new TypeError('expected a SQLite integer');
  return value;
}
function sqlitePort(value: unknown): number {
  const integer = toU64(sqliteInteger(value));
  if (integer > 65535n) throw new RangeError('SQLite integer is outside u16');
  return Number(integer);
}

export async function getSettings(connection: Connection): Promise<DoclingSettings> {
  const row = await connection.get<SettingsRow>(`select enabled, model_manifest_url, default_port, fallback_start_port, fallback_end_port,
    idle_shutdown_ms, request_timeout_ms, updated_at from docling_settings where id = 1`).catch(databaseError);
  if (!row) databaseError('Query returned no rows');
  try {
    return { enabled: toI64(sqliteInteger(row.enabled)) !== 0n, modelManifestUrl: row.model_manifest_url, defaultPort: sqlitePort(row.default_port),
      fallbackStartPort: sqlitePort(row.fallback_start_port), fallbackEndPort: sqlitePort(row.fallback_end_port),
      idleShutdownMs: toU64(sqliteInteger(row.idle_shutdown_ms)), requestTimeoutMs: toU64(sqliteInteger(row.request_timeout_ms)), updatedAt: row.updated_at };
  } catch (cause) { return databaseError(cause); }
}
export async function saveSettings(connection: Connection, draft: DoclingSettingsDraft): Promise<DoclingSettings> {
  validateSettings(draft);
  await connection.run(`insert into docling_settings (
    id, enabled, model_manifest_url, default_port, fallback_start_port, fallback_end_port,
    idle_shutdown_ms, request_timeout_ms, updated_at)
    values (1, ?1, ?2, ?3, ?4, ?5, ?6, ?7, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    on conflict(id) do update set enabled = excluded.enabled, model_manifest_url = excluded.model_manifest_url,
    default_port = excluded.default_port, fallback_start_port = excluded.fallback_start_port,
    fallback_end_port = excluded.fallback_end_port, idle_shutdown_ms = excluded.idle_shutdown_ms,
    request_timeout_ms = excluded.request_timeout_ms, updated_at = excluded.updated_at`,
  [Number(draft.enabled), draft.modelManifestUrl.trim(), draft.defaultPort, draft.fallbackStartPort,
    draft.fallbackEndPort, draft.idleShutdownMs, draft.requestTimeoutMs]).catch(databaseError);
  return getSettings(connection);
}
function validateSettings(draft: DoclingSettingsDraft): void {
  if (!draft.modelManifestUrl.trim()) throw new DoclingError('InvalidSettings', '模型更新源不能为空');
  if (Buffer.byteLength(draft.modelManifestUrl) > 2048) throw new DoclingError('InvalidSettings', '模型更新源过长');
  if (draft.fallbackStartPort > draft.fallbackEndPort) throw new DoclingError('InvalidSettings', 'fallback 起始端口不能大于结束端口');
  validatedUrl(draft.modelManifestUrl);
}
export async function contentSha256ForAttachment(connection: Connection, attachmentId: string): Promise<string> {
  const row = await connection.get('select content_sha256, typeof(content_sha256) as hash_storage_type from attachments where id = ?1', [attachmentId]).catch(databaseError);
  if (!row) throw new DoclingError('InvalidResponse', '找不到附件的内容哈希');
  try {return columnText(row.content_sha256, 0, 'content_sha256', row.hash_storage_type);}
  catch (cause) {return databaseError(cause);}
}
export async function saveParseResponse(connection: Connection, response: ParsedDoclingResponse): Promise<DoclingParseRunDetail> {
  const id = randomUUID();
  let rawResponse: string;
  let jsonContent: string | null;
  try {
    rawResponse = Buffer.from(encodeCanonicalJsonValue(response.rawResponse)).toString('utf8');
    jsonContent = response.jsonContent === null ? null : Buffer.from(encodeCanonicalJsonValue(response.jsonContent)).toString('utf8');
  }
  catch (cause) { throw new DoclingError('InvalidResponse', String(cause), { cause }); }
  await connection.run(`insert into docling_parse_runs (
    id, item_id, attachment_id, content_sha256, service_base_url, docling_status, parse_status,
    json_content, raw_response, error_message, processing_time_seconds, created_at, finished_at)
    values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11,
      strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
  [id, response.itemId, response.attachmentId, response.contentSha256, response.serviceBaseUrl,
    response.doclingStatus, response.parseStatus, jsonContent, rawResponse, response.errorMessage,
    response.processingTimeSeconds]).catch(databaseError);
  return getParseRun(connection, id);
}
export async function listParseRuns(connection: Connection, itemId: string): Promise<DoclingParseRunSummary[]> {
  const rows = await connection.all<SummaryRow>(`select ${SUMMARY_COLUMNS} from docling_parse_runs where item_id = ?1 order by created_at desc limit 100`, [itemId]).catch(databaseError);
  return rows.map(readSummary);
}
export async function getParseRun(connection: Connection, runId: string): Promise<DoclingParseRunDetail> {
  const row = await connection.get<DetailRow>(`select ${SUMMARY_COLUMNS}, json_content, raw_response from docling_parse_runs where id = ?1`, [runId]).catch(databaseError);
  if (!row) throw new DoclingError('ParseRunNotFound');
  try {
    return { ...readSummary(row), jsonContent: row.json_content === null ? null : decodeJsonValue(Buffer.from(row.json_content, 'utf8')),
      rawResponse: decodeJsonValue(Buffer.from(row.raw_response, 'utf8')) };
  } catch (cause) { throw new DoclingError('InvalidResponse', String(cause), { cause }); }
}
function readSummary(row: SummaryRow): DoclingParseRunSummary {
  return { id: row.id, itemId: row.item_id, attachmentId: row.attachment_id, contentSha256: row.content_sha256,
    serviceBaseUrl: row.service_base_url, doclingStatus: row.docling_status, parseStatus: row.parse_status,
    errorMessage: row.error_message, processingTimeSeconds: row.processing_time_seconds,
    createdAt: row.created_at, finishedAt: row.finished_at };
}
