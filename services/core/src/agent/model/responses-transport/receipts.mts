// Original responses_transport/receipts.rs, c54f796. Canonical input is complete; this port reads legacy state without creating a second cumulative receipt.
import type { ModelIdentity } from '@research-assistant/agent-core/protocol';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { ResponsesReceipt } from '../responses-transport.mts';
import { ResponsesInputKind, type CapturedResponsesInput, type PreparedResponsesInput } from '../responses-metadata.mts';

export abstract class ResponsesReceiptSink {
  prepareCanonicalInput(account: string, model: ModelIdentity, input: readonly JsonValue[], captured: CapturedResponsesInput): Promise<PreparedResponsesInput> {
    return this.prepareWithMetadata(account, model, input, ResponsesInputKind.Scoped(captured.authority_items, captured.text_compaction));
  }
  prepareWithAuthority(account: string, model: ModelIdentity, input: readonly JsonValue[], kind: ResponsesInputKind): Promise<readonly JsonValue[]> {
    return kind.textCompaction() ? this.prepareTextCompactionInput(account, model, input) : this.prepareInput(account, model, input);
  }
  async prepareWithMetadata(account: string, model: ModelIdentity, input: readonly JsonValue[], kind: ResponsesInputKind): Promise<PreparedResponsesInput> {
    return {
      input: await (kind.textCompaction() ? this.prepareTextCompactionInput(account, model, input) : this.prepareInput(account, model, input)),
      metadata: null,
    };
  }
  abstract prepareInput(credentialScopeId: string, model: ModelIdentity, input: readonly JsonValue[]): Promise<readonly JsonValue[]>;
  abstract preserve(receipt: ResponsesReceipt): Promise<void>;
  prepareTextCompactionInput(account: string, model: ModelIdentity, input: readonly JsonValue[]): Promise<readonly JsonValue[]> {
    return this.prepareInput(account, model, input);
  }
}
