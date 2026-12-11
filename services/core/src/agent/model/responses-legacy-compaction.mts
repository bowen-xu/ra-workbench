import { isJsonObject } from '@research-assistant/agent-core/primitives';
// Original responses_legacy_compaction.rs, c54f796. Codex endpoint/compact.rs e363b08c, Apache-2.0, Copyright 2025 OpenAI; complete JSON is a candidate window, never a V2 item.
import { setTimeout as delay } from 'node:timers/promises';
import { ModelError, type ModelUsage } from '@research-assistant/agent-core/model';
import { compaction_strategy as strategies, accounting } from '@research-assistant/agent-core/context';
import { isNilUuid, ownedValueEqual, rustTrim } from '@research-assistant/agent-core/primitives';
import { readShape } from '@research-assistant/workbench-backend-sdk/serde';
import { encodeCanonicalJsonValue, decodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { ChatGptLease } from '../authentication/index.mts';
import { ResponsesTransport, MAX_REQUEST, MAX_RESPONSE, validateStatus, raceRevoked, type OwnedHttpResponse } from './responses-transport.mts';
import { LegacyCompactionRetryPolicy } from './responses-legacy-retry.mts';
import type { ResponsesRequestMetadata } from './responses-metadata.mts';
import * as input from './responses-transport/compaction-input.mts';
import * as outputWire from './responses-transport/compaction-output.mts';
import { captureRequest } from './responses-native.mts';
import { field } from './responses-decoder.mts';

export function validateLegacyOutput(output: strategies.CompactionOutput): void {
  if (output.kind !== 'remote_window' || output.value.some(item => item === null || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).length === 0 || !outputWire.valid(item))) {
    throw new strategies.CompactionFailure('InvalidOutput');
  }
}

export interface FrozenCompactHttpRequest {
  readonly bytes: Uint8Array;
  readonly request_id: string;
  readonly metadata: ResponsesRequestMetadata | null;
}

export interface CompactAttemptState {
  lease: ChatGptLease | null;
  refreshed: boolean;
}

export class ResponsesLegacyCompactionStrategy extends strategies.CompactionStrategy {
  retry = LegacyCompactionRetryPolicy.NONE;
  accounting: accounting.ContextAccounting | null = null;
  readonly bindingValue: strategies.CompactionBinding;
  constructor(readonly transport: ResponsesTransport, binding: strategies.CompactionBinding) {
    super();
    strategies.validateCompactionBinding(binding);
    if (binding.kind !== 'remote_window' || binding.model.providerId !== transport.config.provider_id) {
      throw new strategies.CompactionFailure('Incompatible');
    }
    this.bindingValue = structuredClone(binding);
  }
  static new(transport: ResponsesTransport, binding: strategies.CompactionBinding) {
    return new ResponsesLegacyCompactionStrategy(transport, binding);
  }
  withRetryPolicy(retry: LegacyCompactionRetryPolicy) {
    this.retry = retry;
    return this;
  }
  withInputAccounting(value: accounting.ContextAccounting) {
    if (!ownedValueEqual(value.model, this.bindingValue.model)) {
      throw new strategies.CompactionFailure('Incompatible');
    }
    this.accounting = value;
    return this;
  }
  override inputAccounting() {
    return this.accounting;
  }
  binding() {
    return structuredClone(this.bindingValue);
  }
  override retentionPolicy(): strategies.CompactionRetention {
    return 'providerWindow';
  }
  validateOutput(output: strategies.CompactionOutput) {
    return validateLegacyOutput(output);
  }
  async compact(request: strategies.CompactionRequest, signal?: AbortSignal): Promise<strategies.CompactionCandidate> {
    try {
      if (!ownedValueEqual(request.binding, this.bindingValue) || !ownedValueEqual(request.source.model, this.bindingValue.model)) {
        throw new strategies.CompactionFailure('Incompatible');
      }
      const [body, account] = await this.transport.compactJson(request, this.retry, this.accounting, signal);
      if (isJsonObject(body) && Object.hasOwn(body, 'model') && (typeof body.model !== 'string' || body.model === '')) {
        throw new strategies.CompactionFailure('Incompatible');
      }
      const items = field(body, 'output');
      if (!Array.isArray(items)) {
        throw new strategies.CompactionFailure('InvalidOutput');
      }
      let output: strategies.CompactionOutput = { kind: 'remote_window', value: structuredClone(items) };
      this.validateOutput(output);
      output = { kind: 'remote_window', value: output.value.filter(outputWire.keep) };
      this.validateOutput(output);
      let bytes;
      try {
        bytes = strategies.CompactionOutputSerde.encode(output);
      } catch {
        throw new strategies.CompactionFailure('InvalidOutput');
      }
      if (BigInt(bytes.length) > request.max_result_bytes) {
        throw new strategies.CompactionFailure('OutputBudget');
      }
      const observed = field(body, 'usage');
      let usage: ModelUsage = { inputTokens: null, outputTokens: null };
      if (observed !== null) {
        try {
          usage = {
            inputTokens: readShape({ kind: 'u64' }, field(observed, 'input_tokens')) as bigint,
            outputTokens: readShape({ kind: 'u64' }, field(observed, 'output_tokens')) as bigint,
          };
        } catch {
          throw new strategies.CompactionFailure('InvalidOutput');
        }
      }
      const id = field(body, 'id');
      if (id !== null && (typeof id !== 'string' || id === '')) {
        throw new strategies.CompactionFailure('InvalidOutput');
      }
      return {
        binding: structuredClone(this.bindingValue),
        credential_scope_id: account,
        output,
        usage,
        response_id: id,
      };
    } catch (error) {
      if (error instanceof ModelError) {
        throw new strategies.CompactionFailure('Model', error);
      }
      throw error;
    }
  }
}

export async function compactJson(transport: ResponsesTransport, request: strategies.CompactionRequest, retry: LegacyCompactionRetryPolicy, inputAccounting: accounting.ContextAccounting | null, signal?: AbortSignal): Promise<readonly [JsonValue, string]> {
  const prepared = input.prepareRequest(request.source, transport.capabilities().vision);
  const source = { ...prepared, requestId: request.operation_id };
  const encodedSource = source.messages.length === 0 ? {
    ...source,
    messages: [{
        kind: 'assistant' as const,
        phase: null,
        content: [],
        toolCalls: [],
      }],
  } : structuredClone(source);
  const normal = transport.requestBody(encodedSource, false);
  const body: Record<string, JsonValue> = {};
  for (const key of [
    "model",
    "input",
    "instructions",
    "tools",
    "parallel_tool_calls",
    "reasoning",
    "prompt_cache_key",
    "text",
  ]) {
    if (Object.hasOwn(normal, key))
      body[key] = structuredClone(normal[key]!);
  }
  if (transport.auth.kind !== 'Platform' && Object.hasOwn(normal, 'service_tier')) {
    body.service_tier = structuredClone(normal.service_tier!);
  }
  const lease = await transport.acquireChatgptLease();
  const account = lease?.scopeId() ?? transport.config.credential_scope_id;
  if (isNilUuid(account))
    throw new ModelError('Authentication');
  transport.validateNativeHistoryScope(source, account);
  if (!Array.isArray(body.input))
    throw new ModelError('InvalidRequest');
  const normalized = structuredClone(body.input);
  const metadata = await transport.prepareBodyInput(body, source, account, normalized, captureRequest(source, BigInt(normalized.length), false, false));
  input.budget.trimBody(body, source, inputAccounting);
  input.normalizeBody(body, transport.capabilities().vision);
  if (Array.isArray(body.input) && body.input.length === 0) {
    try {
      lease?.check();
    } catch {
      throw new ModelError('Authentication');
    }
    return [{ output: [] }, account];
  }
  delete body.client_metadata;
  let bytes;
  try {
    bytes = encodeCanonicalJsonValue(body);
  } catch {
    throw new ModelError('InvalidRequest');
  }
  if (BigInt(bytes.length) > MAX_REQUEST)
    throw new ModelError('BudgetExceeded');
  const frozen: FrozenCompactHttpRequest = {
    bytes,
    request_id: source.requestId,
    metadata,
  };
  const state: CompactAttemptState = { lease, refreshed: false };
  let failures = 0;
  for (;;) {
    try {
      return [await transport.compactJsonAttempt(frozen, account, state, request.max_result_bytes, signal), account];
    } catch (error) {
      if (!(error instanceof ModelError))
        throw error;
      const wait = retry.delay(error, failures);
      if (wait === null)
        throw error;
      failures++;
      const owner = new AbortController();
      const bound = signal === undefined ? owner.signal : AbortSignal.any([owner.signal, signal]);
      try {
        await raceRevoked(state.lease, () => delay(Number(wait), undefined, { signal: bound }), async () => {
          owner.abort();
        });
      } catch (error) {
        if (signal?.aborted)
          throw new ModelError('Canceled');
        throw error;
      } finally {
        owner.abort();
      }
    }
  }
}

export async function compactJsonAttempt(transport: ResponsesTransport, request: FrozenCompactHttpRequest, account: string, state: CompactAttemptState, maxResultBytes: bigint, signal?: AbortSignal): Promise<JsonValue> {
  let response: OwnedHttpResponse | null = null;
  try {
    for (;;) {
      let http;
      try {
        http = new Request(`${transport.endpoint.replace(/\/+$/u, '')}/compact`, {
          method: 'POST',
          headers: {
            accept: 'application/json',
            'content-type': 'application/json',
            'X-Client-Request-Id': request.request_id,
          },
          body: Buffer.from(request.bytes),
        });
      } catch {
        throw new ModelError('InvalidRequest');
      }
      transport.authorize(http, state.lease);
      request.metadata?.applyHeaders(http);
      transport.applyTurnState(http, account);
      response = await transport.executeWithLease(http, state.lease, transport.config.timeout * 4n, signal);
      if (!state.refreshed && transport.canRefreshChatgptLease() && [401, 403].includes(response.response.status)) {
        await response.close();
        response = null;
        const next = await transport.acquireChatgptLease();
        if (next === null || next.scopeId() !== account)
          throw new ModelError('Authentication');
        state.lease = next;
        state.refreshed = true;
        continue;
      }
      validateStatus(response.response);
      break;
    }
    const contentType = rustTrim((response.response.headers.get('content-type') ?? '').split(';')[0] ?? '');
    if (contentType.toLowerCase() !== 'application/json') {
      throw new ModelError('InvalidStream');
    }
    const limit = maxResultBytes < MAX_RESPONSE ? maxResultBytes : MAX_RESPONSE;
    const length = response.response.headers.get('content-length');
    if (length !== null && /^\d+$/u.test(length) && BigInt(length) > limit) {
      throw new ModelError('BudgetExceeded');
    }
    const chunks: Uint8Array[] = [];
    let total = 0n;
    for (;;) {
      const chunk = await response.chunk(state.lease);
      if (chunk === null)
        break;
      total += BigInt(chunk.length);
      if (total > limit)
        throw new ModelError('BudgetExceeded');
      chunks.push(chunk);
    }
    try {
      state.lease?.check();
    } catch {
      throw new ModelError('Authentication');
    }
    transport.captureTurnState(response.response, account);
    try {
      return decodeJsonValue(Buffer.concat(chunks));
    } catch {
      throw new ModelError('InvalidStream');
    }
  } finally {
    await response?.close();
  }
}
