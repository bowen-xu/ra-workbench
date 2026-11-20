// Original structured_resources/mod.rs. Stable resources, repair drafts, publication and review share this owner.
import {createHash} from 'node:crypto';
import type {Serde} from '@research-assistant/workbench-backend-sdk/serde';
import {encodeCanonicalJsonValue, decodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {JsonOption} from '@research-assistant/workbench-backend-sdk/serde';
import type {ExplicitEvidenceError} from '../ai/structured-resource-validation/explicit.mts';
export * from './commands.mts'; export * from './model.mts';
export {appliedContentForSubmission, patch, patchWith, queryOutcome, write, writeWith} from './drafts.mts';
export {restoreWith as restoreHistoryWith} from './history.mts';
export {importLegacy, importLegacyWithEvidence} from './legacy.mts';
export {requireLegacyImported} from './legacy-guard.mts';
export {ensurePaperResources, findByPaper, get, getHeader, getVersion, hasOwnedDraft, list, listHeaders, readText} from './repository.mts';
export {ReviewRoute, review, reviewWith, type ReviewPolicy} from './review.mts';
export {importStartup, importStartupWithEvidence} from './startup.mts';
export {adoptTemplate, adoptTemplateWith, createTemplate, ensurePaperTemplate} from './templates.mts';
export * as hbs from './hbs.mts';
export type ErrorKind = 'Database' | 'Invalid' | 'NotFound' | 'Conflict' | 'LegacyImportRequired' | 'LegacyImportConflict' | 'Evidence';
export class Error extends globalThis.Error {
  readonly databaseError: globalThis.Error | null; readonly evidence: ExplicitEvidenceError | null;
  constructor(readonly kind: ErrorKind, detail?: string | globalThis.Error | ExplicitEvidenceError) {
    super(kind === 'Database' ? '结构化资源存储不可用' : kind === 'Invalid' ? String(detail ?? '') : kind === 'NotFound' ? '找不到结构化资源' : kind === 'Conflict' ? '资源或草稿版本已变化，请重新读取后修改' : kind === 'LegacyImportRequired' ? '旧文献内容尚未迁移，请先完成启动数据迁移后重试；编辑草稿已保留' : kind === 'LegacyImportConflict' ? '旧文献内容尚未迁移，但正式资源已被修改。为避免遗漏旧正文，迁移已停止，请保留当前及旧版数据后进行恢复' : (detail as ExplicitEvidenceError).message, detail instanceof globalThis.Error ? {cause: detail} : undefined);
    this.name = 'StructuredResourceError'; this.databaseError = kind === 'Database' ? detail as globalThis.Error : null; this.evidence = kind === 'Evidence' ? detail as ExplicitEvidenceError : null;
  }
  static fromDatabase(cause: unknown): Error {return new Error('Database', cause instanceof globalThis.Error ? cause : new globalThis.Error(String(cause)));}
  static fromEvidence(error: ExplicitEvidenceError): Error {return error.data !== null ? new Error('Evidence', error) : new Error('Invalid', error.message);}
  commandCode(): string {switch (this.kind) {case 'Conflict': return 'revision_conflict'; case 'NotFound': return 'not_found'; case 'Database': return 'storage_error'; case 'Invalid': case 'Evidence': return 'invalid_input'; case 'LegacyImportRequired': return 'legacy_import_required'; case 'LegacyImportConflict': return 'legacy_import_conflict';}}
  override toString(): string {return this.message;}
}
export function hash(text: string): string {return createHash('sha256').update(text, 'utf8').digest('hex');}
export function encode<T>(value: T, serde?: Serde<T>): string {try {return Buffer.from(serde === undefined ? encodeCanonicalJsonValue(value as JsonValue) : serde.encode(value)).toString();} catch {throw new Error('Invalid', '无法编码结构化资源');}}
export function decode<T = JsonValue>(text: string, serde?: Serde<T>): T {try {return serde === undefined ? decodeJsonValue(new TextEncoder().encode(text)) as T : serde.decode(new TextEncoder().encode(text));} catch {throw new Error('Invalid', '结构化资源存储格式无效');}}
export function optionValue(value: JsonOption): JsonValue {return value === null ? null : value.some;}
export function encodeOption(value: JsonOption): string {return encode(optionValue(value));}
