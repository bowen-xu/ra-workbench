// Sole original context_session::Error owner; facade preserves its identity.
import { ContextCatalogFailure, type ContextCatalogReadError } from '../context-catalog.mts';

const MESSAGES = {
  InvalidInput: 'invalid context request',
  ConversationUnavailable: 'independent conversation unavailable',
  SourceUnavailable: 'selected source unavailable or changed',
  SourceNotIndexed: 'open the PDF and finish text indexing before adding it',
  SourceNotParsed: 'the selected PDF version needs a successful Docling parse',
  SourceParseFailed: 'automatic Docling preparation failed for the selected PDF; check the local Docling service and retry',
  Budget: 'selected context exceeds budget',
  ModelUnavailable: 'model configuration unavailable',
  ConfirmationMismatch: 'confirmed snapshot does not match',
  Unavailable: 'context submission unavailable',
  TaskObservationUnavailable: 'the original task owner is not available for observation',
  QueueAdmissionUnknown: 'queue admission outcome unknown',
} as const;

export interface SourceParseFailedDetail {
  readonly code: string;
  readonly reason: string;
  readonly itemId?: string;
  readonly attachmentId?: string;
  readonly parseRunId?: string;
  readonly requestId?: string;
}

export function sourceParseFailedDetail(detail: unknown): SourceParseFailedDetail | null {
  if (typeof detail !== 'object' || detail === null)
    return null;
  const candidate = detail as Record<string, unknown>;
  if (typeof candidate.code !== 'string' || !candidate.code || typeof candidate.reason !== 'string' || !candidate.reason)
    return null;
  return {
    code: candidate.code,
    reason: candidate.reason,
    ...(typeof candidate.itemId === 'string' && candidate.itemId ? { itemId: candidate.itemId } : {}),
    ...(typeof candidate.attachmentId === 'string' && candidate.attachmentId ? { attachmentId: candidate.attachmentId } : {}),
    ...(typeof candidate.parseRunId === 'string' && candidate.parseRunId ? { parseRunId: candidate.parseRunId } : {}),
    ...(typeof candidate.requestId === 'string' && candidate.requestId ? { requestId: candidate.requestId } : {}),
  };
}

export class Error extends globalThis.Error {
  constructor(readonly kind: keyof typeof MESSAGES | 'NoteTextViewUnstable' | 'NativeCatalogUnavailable', readonly detail?: unknown) {
    const fields = typeof detail === 'object' && detail !== null ? detail : null;
    const page = fields !== null && 'page_id' in fields && typeof fields.page_id === 'string' ? fields.page_id : undefined;
    const request = fields !== null && 'request_id' in fields && typeof fields.request_id === 'string' ? fields.request_id : undefined;
    const parseDetail = kind === 'SourceParseFailed' ? sourceParseFailedDetail(detail) : null;
    const parseMessage = parseDetail
      ? `automatic Docling preparation failed [code=${parseDetail.code}${parseDetail.requestId ? `; requestId=${parseDetail.requestId}` : ''}${parseDetail.parseRunId ? `; parseRunId=${parseDetail.parseRunId}` : ''}]: ${parseDetail.reason}`
      : undefined;
    super(
      kind === 'NoteTextViewUnstable'
        ? `MODEL_NOTE_TEXT_VIEW_UNSTABLE: note text encoding cannot round-trip; page=${page}; request=${request}; preserve editor content; this is not a resource-change error`
        : kind === 'NativeCatalogUnavailable'
          ? String(detail)
          : parseMessage ?? MESSAGES[kind],
    );
  }
  static fromCatalog(error: ContextCatalogReadError): Error {
    return error.kind === 'Native' ? new Error('NativeCatalogUnavailable', error.original) : new Error(error.kind === 'SourceUnavailable' ? 'SourceUnavailable' : 'Unavailable');
  }
  toWire(): unknown {
    if (this.kind === 'NativeCatalogUnavailable') {
      if (this.detail instanceof ContextCatalogFailure) {
        const fields = this.detail.toJSON();
        return {
          ...fields,
          ...(fields.resourceVersion === undefined ? {} : { resourceVersion: BigInt(fields.resourceVersion) }),
          ...(fields.sqliteExtendedCode === undefined ? {} : { sqliteExtendedCode: BigInt(fields.sqliteExtendedCode) }),
        };
      }
      return this.detail;
    }
    const name = this.kind.slice(0, 1).toLowerCase() + this.kind.slice(1);
    return this.kind === 'NoteTextViewUnstable' || this.kind === 'QueueAdmissionUnknown' ? { [name]: this.detail } : name;
  }
}
export { Error as ContextSessionError };
