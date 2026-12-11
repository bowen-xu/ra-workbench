// Original responses_compaction.rs, c54f796. Codex V2 collector e363b08c, Apache-2.0, Copyright 2025 OpenAI; candidate creation does not install state.
import { setTimeout as delay } from 'node:timers/promises';
import { ModelError, type ModelUsage } from '@research-assistant/agent-core/model';
import { accounting, checkpoint, compaction_strategy as strategies, retained_text } from '@research-assistant/agent-core/context';
import { resilience } from '@research-assistant/agent-core';
import { isNilUuid, ownedValueEqual } from '@research-assistant/agent-core/primitives';
import { encodeCanonicalJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { field } from './responses-decoder.mts';
import { ResponsesContinuation } from './responses-continuation.mts';
import { MAX_REQUEST, type ResponsesTransport } from './responses-transport.mts';

export function validateV2Output(output: strategies.CompactionOutput): void {
  if (output.kind !== 'remote_opaque' || !['compaction', 'compaction_summary'].includes(String(field(output.value, 'type'))) || field(output.value, 'id') !== null && typeof field(output.value, 'id') !== 'string' || typeof field(output.value, 'encrypted_content') !== 'string') {
    throw new strategies.CompactionFailure('InvalidOutput');
  }
}

export function retainedV2Inputs(saved: checkpoint.ContextCheckpoint): bigint {
  const messages = [...saved.retained, ...(saved.canonical_context?.messages ?? [])];
  if (messages.some(message => message.role !== 'user')) {
    throw new ModelError('UnsupportedCapability');
  }
  return BigInt(messages.length);
}

export async function validateInstalledWindow(transport: ResponsesTransport, saved: checkpoint.ContextCheckpoint, request: Parameters<ResponsesTransport['requestBody']>[0]): Promise<void> {
  try {
    checkpoint.validateContextCheckpoint(saved, MAX_REQUEST);
  } catch {
    throw new ModelError('InvalidRequest');
  }
  if (!ownedValueEqual(saved.binding.model, request.model) || request.model.providerId !== transport.config.provider_id) {
    throw new ModelError('UnsupportedCapability');
  }
  const body = transport.requestBody(request, false);
  const hasNative = request.messages.some(message => message.kind === 'canonicalOutput' && message.item.native !== null);
  const opaque = ['remote_opaque', 'remote_window'].includes(saved.output.kind);
  let lease = null;
  if (hasNative || opaque) {
    lease = await transport.acquireChatgptLease();
    if (lease !== null) {
      try {
        lease.check();
      } catch {
        throw new ModelError('Authentication');
      }
    }
  }
  const account = lease?.scopeId() ?? transport.config.credential_scope_id;
  if (hasNative) {
    if (isNilUuid(account))
      throw new ModelError('Authentication');
    transport.validateNativeHistoryScope(request, account);
  }
  if ((saved.output.kind === 'text_summary' || saved.output.kind === 'reset_window') && saved.credential_scope_id === null) { }
  else if (saved.output.kind === 'remote_opaque' || saved.output.kind === 'remote_window') {
    if (isNilUuid(account) || saved.credential_scope_id !== account) {
      throw new ModelError('Authentication');
    }
    const owner = new ResponsesContinuation(saved.window_id, structuredClone(request.model), MAX_REQUEST);
    if (saved.output.kind === 'remote_opaque') {
      owner.bindCompactionSync(account, request.model, saved.output.value, retainedV2Inputs(saved));
    } else {
      owner.bindWindowWithCanonicalSync(account, request.model, saved.output.value, saved.schema_version === 4 ? BigInt(saved.canonical_context?.messages.length ?? 0) : 0n);
    }
    if (!Array.isArray(body.input))
      throw new ModelError('InvalidRequest');
    let authority = 0n;
    for (const message of request.messages) {
      if (message.kind !== 'system')
        break;
      authority++;
    }
    body.input = owner.expandCompaction(body.input, authority);
  } else {
    throw new ModelError('UnsupportedCapability');
  }
  let bytes;
  try {
    bytes = encodeCanonicalJsonValue(body);
  } catch {
    throw new ModelError('InvalidRequest');
  }
  if (BigInt(bytes.length) > MAX_REQUEST)
    throw new ModelError('BudgetExceeded');
}

export class ResponsesV2CompactionStrategy extends strategies.CompactionStrategy {
  retry: resilience.RetryPolicy = {
    max_attempts: 1,
    base_delay_ms: 0n,
    max_delay_ms: 0n,
  };
  retained_text: retained_text.RetainedTextPolicy = new retained_text.Utf8RetainedTextPolicy(64000n);
  accounting: accounting.ContextAccounting | null = null;
  readonly bindingValue: strategies.CompactionBinding;
  constructor(readonly transport: ResponsesTransport, binding: strategies.CompactionBinding) {
    super();
    strategies.validateCompactionBinding(binding);
    if (binding.kind !== 'remote_opaque' || binding.model.providerId !== transport.config.provider_id) {
      throw new strategies.CompactionFailure('Incompatible');
    }
    this.bindingValue = structuredClone(binding);
  }
  static new(transport: ResponsesTransport, binding: strategies.CompactionBinding) {
    return new ResponsesV2CompactionStrategy(transport, binding);
  }
  withInputAccounting(value: accounting.ContextAccounting) {
    if (!ownedValueEqual(value.model, this.bindingValue.model)) {
      throw new strategies.CompactionFailure('Incompatible');
    }
    this.accounting = value;
    return this;
  }
  withRetainedTextPolicy(policy: retained_text.RetainedTextPolicy) {
    if (policy.maxTokens() === 0n) {
      throw new strategies.CompactionFailure('InvalidBudget');
    }
    this.retained_text = policy;
    return this;
  }
  withRetryPolicy(retry: resilience.RetryPolicy) {
    if (retry.max_attempts === 0 || retry.base_delay_ms > retry.max_delay_ms || retry.max_delay_ms > 30000n) {
      throw new ModelError('InvalidRequest');
    }
    this.retry = { ...retry, max_attempts: Math.min(retry.max_attempts, 3) };
    return this;
  }
  override inputAccounting() {
    return this.accounting;
  }
  override retainedTextPolicy() {
    return this.retained_text;
  }
  binding() {
    return structuredClone(this.bindingValue);
  }
  override retentionPolicy(): strategies.CompactionRetention {
    return 'recentUserMessages';
  }
  validateOutput(output: strategies.CompactionOutput) {
    return validateV2Output(output);
  }
  async compact(request: strategies.CompactionRequest, signal?: AbortSignal): Promise<strategies.CompactionCandidate> {
    let attempts = 0;
    for (;;) {
      attempts++;
      try {
        return await this.compactOnce(request, signal);
      } catch (error) {
        if (!(error instanceof strategies.CompactionFailure) || error.code !== 'Model' || error.modelError === undefined) {
          throw error;
        }
        const decision = resilience.decideRetry(this.retry, error.modelError, attempts);
        if (decision.kind === 'stop')
          throw error;
        try {
          await delay(Number(decision.delay_ms), undefined, signal === undefined ? undefined : { signal });
        } catch (cause) {
          if (signal?.aborted) {
            throw new strategies.CompactionFailure('Model', new ModelError('Canceled'));
          }
          throw cause;
        }
      }
    }
  }
  async compactOnce(request: strategies.CompactionRequest, signal?: AbortSignal): Promise<strategies.CompactionCandidate> {
    try {
      if (!ownedValueEqual(request.binding, this.bindingValue) || !ownedValueEqual(request.source.model, this.bindingValue.model)) {
        throw new strategies.CompactionFailure('Incompatible');
      }
      const source = { ...structuredClone(request.source), requestId: request.operation_id };
      await using stream = await this.transport.startOwnedInner(source, true, false, this.accounting, signal);
      let responseId: string | null = null;
      let usage: ModelUsage = { inputTokens: null, outputTokens: null };
      let completed = false;
      for (;;) {
        const event = await stream.next(signal);
        if (event === null)
          break;
        if (event.kind === 'started') {
          if (event.actualModel.providerId !== this.bindingValue.model.providerId) {
            throw new strategies.CompactionFailure('Incompatible');
          }
          responseId = event.responseId;
        } else if (event.kind === 'startedWithoutModel') {
          responseId = event.responseId;
        } else if (event.kind === 'modelIdentityObserved') {
          if (event.model.providerId !== this.bindingValue.model.providerId) {
            throw new strategies.CompactionFailure('Incompatible');
          }
        } else if (event.kind === 'usage') {
          usage = event.usage;
        } else if (event.kind === 'completed' && event.reason === 'stop') {
          completed = true;
          break;
        } else {
          throw new strategies.CompactionFailure('InvalidOutput');
        }
      }
      if (!completed || responseId === null)
        throw new ModelError('IncompleteStream');
      if (stream.compaction_output === null)
        throw new ModelError('InvalidStream');
      const output: strategies.CompactionOutput = { kind: 'remote_opaque', value: stream.compaction_output };
      stream.compaction_output = null;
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
      return {
        binding: structuredClone(this.bindingValue),
        credential_scope_id: stream.credential_scope_id,
        output,
        usage,
        response_id: responseId,
      };
    } catch (error) {
      if (error instanceof ModelError) {
        throw new strategies.CompactionFailure('Model', error);
      }
      throw error;
    }
  }
}
