// Adapted from docling-pdf 2.45.7, lib.rs:163-267 (MIT, Artem Kustikov).
// Upstream notice: services/docling/THIRD_PARTY_NOTICES.md.
import {PageWalkTimeout} from '../patches/buffered-cancellation.mts';

export type PdfErrorKind = 'Pdfium' | 'Document' | 'Layout' | 'Ocr' | 'Timeout' | 'Encrypted';
export type EncryptionFailure = 'WrongPassword' | 'NeedPassword' | {message: string};
export class PdfError extends Error {
  constructor(readonly kind: PdfErrorKind, readonly detail: string | EncryptionFailure, options?: ErrorOptions) {
    const text = typeof detail === 'string' ? detail : detail.message;
    super(kind === 'Pdfium' ? `pdf: pdfium error: ${text}`
      : kind === 'Encrypted' ? text === 'WrongPassword' ? 'pdf: the PDF is encrypted and the password is wrong'
        : text === 'NeedPassword' ? 'pdf: the PDF is encrypted: a password is required' : `pdf: the PDF is encrypted: ${text}`
      : `pdf: ${text}`, options);
    this.name = 'PdfError';
  }
}
export function timeoutSentinel(): PdfError {return new PdfError('Timeout', 'document timeout exceeded');}
export function isTimeout(cause: unknown): boolean {
  return cause instanceof PdfError && cause.kind === 'Timeout' || cause instanceof PageWalkTimeout;
}
export type Result<T> = {ok: true; value: T} | {ok: false; error: unknown};
export async function capture<T>(operation: () => T | Promise<T>): Promise<Result<T>> {
  try {return {ok: true, value: await operation()};} catch (error) {return {ok: false, error};}
}
export class Completion {
  private constructor(readonly kind: 'Complete' | 'TimedOut', readonly pagesDone: number | null,
    readonly pagesSelected: number | null, readonly budgetMs: number | null) {}
  static complete(): Completion {return new Completion('Complete', null, null, null);}
  static timeout(pagesDone: number, pagesSelected: number, budgetMs: number): Completion {
    return new Completion('TimedOut', pagesDone, pagesSelected, budgetMs);
  }
  timedOut(): boolean {return this.kind === 'TimedOut';}
  message(): string | null {
    return this.kind === 'Complete' ? null : `document timeout of ${(this.budgetMs! / 1000).toFixed(3)}s exceeded after ${this.pagesDone} of ${this.pagesSelected} pages; the output holds the pages processed`;
  }
}
