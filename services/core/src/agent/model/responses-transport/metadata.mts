// Original responses_transport/metadata.rs, c54f796. Freeze provider metadata with input; Platform does not inherit Codex metadata fields.
import type { ModelRequest } from '@research-assistant/agent-core/model';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { CapturedResponsesInput, ResponsesRequestMetadata } from '../responses-metadata.mts';
import type { ResponsesTransport } from '../responses-transport.mts';

export async function prepareBodyInput(transport: ResponsesTransport, body: Record<string, JsonValue>, request: ModelRequest, account: string, input: readonly JsonValue[], captured: CapturedResponsesInput): Promise<ResponsesRequestMetadata | null> {
  const prepared = await transport.receipts.prepareCanonicalInput(account, structuredClone(request.model), input, captured);
  body.input = [...prepared.input];
  if (transport.kind === 'ChatGpt') {
    prepared.metadata?.applyBody(body);
    return prepared.metadata;
  }
  return null;
}
