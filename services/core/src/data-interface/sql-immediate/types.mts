import {createHash} from 'node:crypto';
import {defineSerde, writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import {ConversationBindingSerde} from '@research-assistant/agent-core/conversation';
import {rustTrim} from '@research-assistant/agent-core/primitives';
import type {ReadFence} from '@research-assistant/data-runtime';
import type {ConversationBinding} from '@research-assistant/agent-core/conversation';
import type {CatalogError} from '@research-assistant/agent-core/conversation';

export const KIND = 'agent.rollback_authority';
export const VERSION = 1;
const rollbackFingerprint = defineSerde<{kind: string; version: number; operation_id: string;
  conversation_id: string; binding: ConversationBinding}>({kind: 'struct', denyUnknown: false, fields: {
  kind: {shape: {kind: 'string'}}, version: {shape: {kind: 'u32'}},
  operation_id: {shape: {kind: 'uuid'}}, conversation_id: {shape: {kind: 'uuid'}},
  binding: {shape: ConversationBindingSerde.shape},
}});
export interface ReceiptIdentity {readonly operationId: string; readonly kind: string; readonly version: number; readonly fingerprint: Buffer;}
export class AuthorizeRollback {
  constructor(readonly operationId: string, readonly conversationId: string, readonly binding: ConversationBinding) {}
  fingerprint(): Buffer {
    if (this.operationId === '00000000-0000-0000-0000-000000000000' || this.conversationId === '00000000-0000-0000-0000-000000000000'
      || !rustTrim(this.binding.resourceId) || [...this.binding.resourceId].length > 256 || this.binding.resourceId.includes('\0')) {
      throw new SqlImmediateFailure('Invalid', SqlImmediateDiagnostic.forOperation(this.operationId, undefined, 'validate', 'invalid_authorization_identity'));
    }
    try {
      return createHash('sha256').update(rollbackFingerprint.encode({kind: KIND, version: VERSION, operation_id: this.operationId,
        conversation_id: this.conversationId, binding: this.binding})).digest();
    } catch (cause) {throw new SqlImmediateFailure('Invalid', SqlImmediateDiagnostic.forOperation(this.operationId, undefined, 'validate', 'authorization_encoding_failed'), cause);}
  }
}
export interface SqlImmediateReceipt {readonly operationId: string; readonly epoch: string; readonly sqlFence: ReadFence; readonly fingerprint: Buffer; readonly result: null; readonly replayed: boolean;}
export type SqlImmediateStatus = {readonly kind: 'committed'; readonly receipt: SqlImmediateReceipt}
  | {readonly kind: 'noSqlReceipt'; readonly epoch: string; readonly sqlFence: ReadFence; readonly closed: boolean}
  | {readonly kind: 'unconfirmed'; readonly epoch: string; readonly sqlFence: ReadFence; readonly blocked: boolean; readonly closed: boolean; readonly reason: string};

/** Safe numeric/code diagnostics exclude SQL messages, statement text and bindings. */
export class SqlImmediateDiagnostic {
  sqliteCode: string | null = null;
  sqliteExtendedCode: number | null = null;
  constructor(readonly operationId: string, readonly epoch: string | null, readonly sqlFence: string | null,
    readonly phase: string, public safeCause: string) {}
  static forOperation(operationId: string, fence: ReadFence | undefined, phase: string, safeCause: string): SqlImmediateDiagnostic {
    return new SqlImmediateDiagnostic(operationId, fence?.epoch ?? null, fence?.position.toString() ?? null, phase, safeCause);
  }
  clone(operationId = this.operationId): SqlImmediateDiagnostic {
    const value = new SqlImmediateDiagnostic(operationId, this.epoch, this.sqlFence, this.phase, this.safeCause);
    value.sqliteCode = this.sqliteCode; value.sqliteExtendedCode = this.sqliteExtendedCode;
    return value;
  }
  sqlite(error: unknown): this {
    if (typeof error === 'object' && error !== null) {
      const errno = 'errno' in error && typeof error.errno === 'number' && Number.isSafeInteger(error.errno) ? error.errno : undefined;
      if (errno !== undefined) this.sqliteExtendedCode = errno;
      if (errno !== undefined) {
        // rusqlite serializes the primary SQLite result code as its enum
        // variant. Keep that public identity when the Node driver exposes the
        // C numeric code plus an extended code (for example 1/787/1811/23).
        this.sqliteCode = ({1: 'Unknown', 10: 'SystemIoFailure', 19: 'ConstraintViolation', 23: 'AuthorizationForStatementDenied'} as Record<number, string>)[errno & 0xff]
          ?? (typeof (error as Record<string, unknown>).code === 'string' && /^SQLITE_[A-Z_]+$/.test((error as Record<string, unknown>).code as string) ? (error as Record<string, unknown>).code as string : null);
      } else if ('code' in error && typeof error.code === 'string' && /^SQLITE_[A-Z_]+$/.test(error.code)) this.sqliteCode = error.code;
    }
    return this;
  }
  toJSON() {
    return {operationId: this.operationId, epoch: this.epoch, sqlFence: this.sqlFence,
      phase: this.phase, sqliteCode: this.sqliteCode, sqliteExtendedCode: this.sqliteExtendedCode,
      safeCause: this.safeCause};
  }
}
const diagnosticWire = defineSerde<ReturnType<SqlImmediateDiagnostic['toJSON']>>({kind: 'struct', denyUnknown: false,
  fields: {operationId: {shape: {kind: 'uuid'}}, epoch: {shape: {kind: 'option', item: {kind: 'uuid'}}},
    sqlFence: {shape: {kind: 'option', item: {kind: 'string'}}}, phase: {shape: {kind: 'string'}},
    sqliteCode: {shape: {kind: 'option', item: {kind: 'string'}}},
    sqliteExtendedCode: {shape: {kind: 'option', item: {kind: 'i32'}}}, safeCause: {shape: {kind: 'string'}}}});
/** Original derives Serialize only; keep diagnostic instances and ordinary JSON callers unchanged. */
export const SqlImmediateDiagnosticSerde = defineSerde<SqlImmediateDiagnostic>({
  kind: 'transform', shape: diagnosticWire.shape,
  encode(value) {return (value as SqlImmediateDiagnostic).toJSON();},
  decode() {throw new Error('SQL immediate diagnostics are serialize-only');},
});
export type SqlFailureKind = 'Domain' | 'Invalid' | 'Unmanaged' | 'Conflict' | 'Unknown' | 'RecoveryRequired' | 'Unavailable' | 'Corrupt';
const CODES: Record<SqlFailureKind, string> = {Domain: 'DATA_SQL_DOMAIN', Invalid: 'DATA_SQL_INVALID', Unmanaged: 'DATA_SQL_UNMANAGED',
  Conflict: 'DATA_SQL_OPERATION_CONFLICT', Unknown: 'DATA_SQL_COMMIT_UNKNOWN', RecoveryRequired: 'DATA_SQL_RECOVERY_REQUIRED', Unavailable: 'DATA_SQL_UNAVAILABLE', Corrupt: 'DATA_SQL_CORRUPT'};
export class SqlImmediateFailure extends Error {
  readonly code: string;
  constructor(readonly kind: SqlFailureKind, readonly reason: SqlImmediateDiagnostic | CatalogError, cause?: unknown) {
    super(CODES[kind], {cause}); this.name = 'SqlImmediateFailure'; this.code = CODES[kind];
  }
  diagnostic(): SqlImmediateDiagnostic | undefined {return this.reason instanceof SqlImmediateDiagnostic ? this.reason : undefined;}
  toJSON() {
    if (this.kind === 'Domain') return {code: this.code, reason: String(this.reason)};
    const detail = this.diagnostic(); if (!detail) throw new TypeError('SQL failure diagnostic missing');
    return {code: this.code, reason: detail.toJSON()};
  }
}
export class SqlMutationError extends Error {constructor(readonly kind: 'Domain' | 'Sql', readonly original: unknown) {super('SQL_MUTATION_' + kind.toUpperCase(), {cause: original});}}
export const SqlImmediateFailureSerde = defineSerde<SqlImmediateFailure>({kind: 'custom',
  read() {throw new Error('SQL immediate failures are serialize-only');},
  write(value) {
    if (!(value instanceof SqlImmediateFailure)) throw new TypeError('SQL immediate failure required');
    if (value.kind === 'Domain') return value.toJSON();
    const detail = value.diagnostic(); if (!detail) throw new TypeError('SQL failure diagnostic missing');
    return {code: value.code, reason: writeShape(SqlImmediateDiagnosticSerde.shape, detail)};
  },
});
export class SqlAuthorizationError extends Error {constructor(readonly kind: 'Domain' | 'Sql', readonly original: unknown) {super('SQL_AUTHORIZATION_' + kind.toUpperCase(), {cause: original});}}
export function diagnostic(operationId: string, fence: ReadFence | undefined, phase: string, cause: string): SqlImmediateDiagnostic {return SqlImmediateDiagnostic.forOperation(operationId, fence, phase, cause);}
