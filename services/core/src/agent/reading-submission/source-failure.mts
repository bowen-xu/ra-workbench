// Original reading_submission/source_failure.rs, c54f796: retain original storage/unknown payload.
import {decodeJsonValue, encodeCanonicalJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {NativeFailureSerde, type NativeFailure} from '../../runtime-plugins/literature-hbs/failure.wire.mts';
import {Error, type PrepareRequest} from '../reading-submission.mts';
export class SourceFailure extends globalThis.Error {
  private constructor(readonly original: Error, message: string, readonly diagnostic: NativeFailure, readonly codeOverride: string | null, readonly conversationId: string, readonly requestId: string, readonly paperId: string, readonly paperContextSnapshotId: string) {super(message); this.name = 'PaperSubmissionSourceFailure';}
  static attach(original: Error, message: string, diagnostic: NativeFailure | null, codeOverride: string | null, request: PrepareRequest): Error {
    if (diagnostic === null) return original;
    return new Error('Source', new SourceFailure(original, message, diagnostic, codeOverride, request.conversationId, request.requestId, request.paperId, request.paperContextSnapshotId));
  }
  code(): string {return this.codeOverride ?? this.original.code();}
  toJSON(): JsonValue {
    const original = this.original.toJSON();
    if (typeof original !== 'string' && (original === null || typeof original !== 'object' || Array.isArray(original))) throw new globalThis.Error('invalid paper error representation');
    // serde_json::Map sorts the complete recursively materialized Value, preserving full-width numbers.
    return decodeJsonValue(encodeCanonicalJsonValue({...(typeof original === 'string' ? {} : original), code: this.code(), message: this.message, nativeFailure: decodeJsonValue(NativeFailureSerde.encode(this.diagnostic)), paperContextOperation: 'submission', conversationId: this.conversationId, requestId: this.requestId, paperId: this.paperId, paperContextSnapshotId: this.paperContextSnapshotId}));
  }
}
