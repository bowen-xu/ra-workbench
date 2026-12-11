// Port of conversation/catalog/mutation.rs at Workbench c54f796.
import { CatalogError } from '../catalog.mts';
import type { ConversationBinding } from '../catalog.wire.mts';
import type { ConversationId } from '../identity.mts';
import type { CatalogMutationDiagnostic } from './mutation.wire.mts';

export type { CatalogMutationDiagnostic } from './mutation.wire.mts';
export { CatalogMutationDiagnosticSerde } from './mutation.wire.mts';
import { isNilUuid, rustTrim } from '../../primitives.mts';

export interface ArchiveConversation {
  readonly operation_id: string;
  readonly id: ConversationId;
  readonly archived: boolean;
  readonly expected_watermark: bigint | null;
}

export function validateArchive(command: ArchiveConversation): void {
  if (isNilUuid(command.operation_id) || isNilUuid(command.id)
    || command.archived !== (command.expected_watermark !== null)
    || command.expected_watermark !== null && command.expected_watermark > 9007199254740991n) {
    throw new CatalogError('InvalidInput');
  }
}

export interface CreateBoundConversation {
  readonly operation_id: string;
  readonly id: ConversationId;
  readonly binding: ConversationBinding;
}

export function validateCreateBound(command: CreateBoundConversation): void {
  const resource = command.binding.resourceId;
  if (isNilUuid(command.operation_id) || isNilUuid(command.id) || rustTrim(resource) === ''
    || [...resource].length > 256 || resource.includes('\0')) {
    throw new CatalogError('InvalidInput');
  }
}

export interface RenameConversation {
  readonly operation_id: string;
  readonly id: ConversationId;
  readonly expected_title: string;
  readonly title: string;
}

export function validateRename(command: RenameConversation): void {
  const title = rustTrim(command.title);
  if (isNilUuid(command.operation_id) || isNilUuid(command.id) || title === '' || [...title].length > 180
    || title.includes('\0')) {
    throw new CatalogError('InvalidInput');
  }
}

export interface CatalogMutationProof {
  readonly operation_id: string;
  readonly conversation_id: ConversationId;
  readonly epoch: string;
  readonly sql_fence: bigint;
  readonly replayed: boolean;
}
export type CatalogMutationStatus = {
  readonly kind: 'committed';
  readonly proof: CatalogMutationProof;
} | {
  readonly kind: 'noSqlReceipt';
  readonly epoch: string;
  readonly sql_fence: bigint;
  readonly closed: boolean;
} | {
  readonly kind: 'unconfirmed';
  readonly epoch: string;
  readonly sql_fence: bigint;
  readonly blocked: boolean;
  readonly closed: boolean;
  readonly reason: string;
};
export type RenameProof = CatalogMutationProof;
export type CreateBoundProof = CatalogMutationProof;
export type ArchiveProof = CatalogMutationProof;
export type RenameStatus = CatalogMutationStatus;
export type CreateBoundStatus = CatalogMutationStatus;
export type ArchiveStatus = CatalogMutationStatus;
const DATA_CODES = {
  Invalid: 'DATA_SQL_INVALID',
  Unmanaged: 'DATA_SQL_UNMANAGED',
  Conflict: 'DATA_SQL_OPERATION_CONFLICT',
  Unknown: 'DATA_SQL_COMMIT_UNKNOWN',
  Partial: 'DATA_OPERATION_PARTIAL',
  ExternalUnknown: 'DATA_OPERATION_OUTCOME_UNKNOWN',
  RecoveryRequired: 'DATA_SQL_RECOVERY_REQUIRED',
  Unavailable: 'DATA_SQL_UNAVAILABLE',
  Corrupt: 'DATA_SQL_CORRUPT',
} as const;
export type CatalogDataFailureKind = keyof typeof DATA_CODES;

export function catalogDataFailureCode(kind: CatalogDataFailureKind): string {
  return DATA_CODES[kind];
}

export class CatalogDataFailure extends Error {
  readonly kind: CatalogDataFailureKind;
  readonly diagnostic: CatalogMutationDiagnostic;
  constructor(kind: CatalogDataFailureKind, diagnostic: CatalogMutationDiagnostic) {
    super(`${DATA_CODES[kind]}: ${JSON.stringify(diagnostic)}`);
    this.name = 'CatalogDataFailure';
    this.kind = kind;
    this.diagnostic = structuredClone(diagnostic);
  }
  toJSON(): {
    readonly code: string;
    readonly reason: CatalogMutationDiagnostic;
  } {
    return { code: DATA_CODES[this.kind], reason: this.diagnostic };
  }
}

export class CatalogMutationError extends Error {
  readonly kind: 'domain' | 'data';
  constructor(readonly failure: CatalogError | CatalogDataFailure) {
    super(failure.message, { cause: failure });
    this.name = 'CatalogMutationError';
    this.kind = failure instanceof CatalogDataFailure ? 'data' : 'domain';
  }
}
export type CatalogMutationFuture<T> = Promise<T>;
