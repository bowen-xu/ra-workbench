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

export class Error extends globalThis.Error {
  constructor(readonly kind: keyof typeof MESSAGES | 'NoteTextViewUnstable' | 'NativeCatalogUnavailable', readonly detail?: unknown) {
    const fields = typeof detail === 'object' && detail !== null ? detail : null;
    const page = fields !== null && 'page_id' in fields && typeof fields.page_id === 'string' ? fields.page_id : undefined;
    const request = fields !== null && 'request_id' in fields && typeof fields.request_id === 'string' ? fields.request_id : undefined;
    super(kind === 'NoteTextViewUnstable' ? `MODEL_NOTE_TEXT_VIEW_UNSTABLE: note text encoding cannot round-trip; page=${page}; request=${request}; preserve editor content; this is not a resource-change error` : kind === 'NativeCatalogUnavailable' ? String(detail) : MESSAGES[kind]);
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
