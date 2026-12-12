// Original textual checkpoint strategy from text_compaction.rs, c54f796; Codex e363b08c, Apache-2.0.
import { CompactionFailure, CompactionStrategy, checkCompactionSignal, sameCompactionBinding, validateCompactionBinding } from './compaction-strategy.mts';
import type { CompactionBinding, CompactionCandidate, CompactionOutput, CompactionRequest } from './compaction-strategy.mts';
import { ModelError, validateModelRequest } from '../model/types.mts';
import type { ModelRequest, ModelTransport } from '../model/types.mts';
import { ResponseAssembler } from '../model/stream.mts';
import { decideRetry } from '../resilience.mts';
import type { RetryPolicy } from '../resilience.mts';
import { RunError } from '../runner/error.mts';
import type { RetryWait } from '../runner/contracts.mts';
import { removeOldest } from './text-compaction-retry.mts';
import type { MutableCompactionRequest } from './text-compaction-retry.mts';
import { rustTrim, utf8Length } from '../primitives.mts';

const HANDOFF_PROMPT = 'You are performing a CONTEXT CHECKPOINT COMPACTION. Create a handoff summary for another model that will resume the task. Include current progress and key decisions; important constraints and user preferences; remaining tasks and clear next steps; critical data, examples and references. Preserve research evidence identities, original-source anchors, versions, experiment parameters and caveats. Be concise and structured. Do not execute tools or perform the unfinished task.';

export class TextCompactionStrategy extends CompactionStrategy {
  #prompt = HANDOFF_PROMPT;
  readonly #transport: ModelTransport;
  readonly #binding: CompactionBinding;
  #retry: RetryPolicy = {
    max_attempts: 1,
    base_delay_ms: 0n,
    max_delay_ms: 0n,
  };
  #retryWait: RetryWait | null = null;
  constructor(transport: ModelTransport, binding: CompactionBinding) {
    super();
    validateCompactionBinding(binding);
    if (binding.kind !== 'text_summary') {
      throw new CompactionFailure('Incompatible');
    }
    this.#transport = transport;
    this.#binding = structuredClone(binding);
  }
  static new(transport: ModelTransport, binding: CompactionBinding): TextCompactionStrategy {
    return new TextCompactionStrategy(transport, binding);
  }
  withCompactPrompt(prompt: string): this {
    validateCompactPrompt(prompt);
    this.#prompt = prompt;
    return this;
  }
  withRetryPolicy(policy: RetryPolicy, wait: RetryWait): this {
    if (policy.max_attempts === 0 || policy.base_delay_ms > policy.max_delay_ms || policy.max_delay_ms > 30000n) {
      throw new CompactionFailure('InvalidBudget');
    }
    this.#retry = structuredClone(policy);
    this.#retryWait = wait;
    return this;
  }
  async #attempt(request: ModelRequest, maxBytes: bigint, signal?: AbortSignal): Promise<CompactionCandidate> {
    try {
      validateModelRequest(request, this.#transport.capabilities());
      const accounting = this.#transport.contextAccounting();
      if (accounting !== null) {
        try {
          accounting.check(this.#binding.model, request.messages, request.tools);
        } catch (error) {
          if (error instanceof ModelError && error.code === 'BudgetExceeded') {
            throw new ModelError('ContextWindowExceeded');
          }
          throw error;
        }
      }
      const requestedModel = structuredClone(request.model);
      await using stream = await this.#transport.startTextCompaction(request, signal);
      const assembler = new ResponseAssembler({
        textBytes: maxBytes,
        argumentBytes: 1n,
        toolCalls: 1n,
      }).withRequestedModel(requestedModel);
      for (;;) {
        const event = await stream.next(signal);
        if (event === null)
          break;
        if (event.kind === 'toolCallStarted' || event.kind === 'outputItemDone' && event.item.normalized?.type === 'toolCall') {
          throw new CompactionFailure('InvalidOutput');
        }
        const completed = event.kind === 'completed';
        assembler.push(event);
        if (completed)
          break;
      }
      const response = assembler.finish();
      const actual = response.actualModel;
      const model = this.#binding.model;
      if (actual.providerId !== model.providerId || actual.modelId !== model.modelId || actual.revision !== model.revision) {
        throw new CompactionFailure('InvalidOutput');
      }
      return {
        binding: structuredClone(this.#binding),
        credential_scope_id: null,
        output: { kind: 'text_summary', value: response.text },
        usage: response.usage,
        response_id: response.responseId,
      };
    } catch (error) {
      if (error instanceof ModelError)
        throw new CompactionFailure('Model', error);
      throw error;
    }
  }
  override textCompactionPrompt(): string {
    return this.#prompt;
  }
  binding(): CompactionBinding {
    return structuredClone(this.#binding);
  }
  override acceptsBinding(stored: CompactionBinding): boolean {
    try {
      validateCompactionBinding(stored);
    } catch {
      return false;
    }
    return stored.kind === 'text_summary' && stored.strategy_id === this.#binding.strategy_id && stored.state_schema === this.#binding.state_schema;
  }
  validateOutput(output: CompactionOutput): void {
    if (output.kind !== 'text_summary') {
      throw new CompactionFailure('InvalidOutput');
    }
  }
  async compact(input: CompactionRequest, signal?: AbortSignal): Promise<CompactionCandidate> {
    checkCompactionSignal(signal);
    const sourceModel = input.source.model, model = this.#binding.model;
    if (!sameCompactionBinding(input.binding, this.#binding) || sourceModel.providerId !== model.providerId || sourceModel.modelId !== model.modelId
      || sourceModel.revision !== model.revision) {
      throw new CompactionFailure('Incompatible');
    }
    const request: MutableCompactionRequest = {
      ...structuredClone(input.source),
      requestId: input.operation_id,
      messages: [
        ...structuredClone(input.source.messages),
        {
          kind: 'user',
          content: [{ kind: 'text', text: this.#prompt }],
          sourceItemId: null,
        },
      ],
      tools: [],
      parallelToolCalls: false,
    };
    let attempts = 0;
    for (;;) {
      attempts = Math.min(255, attempts + 1);
      try {
        return await this.#attempt(structuredClone(request), input.max_result_bytes, signal);
      } catch (error) {
        if (!(error instanceof CompactionFailure) || error.code !== 'Model' || error.modelError === undefined) {
          throw error;
        }
        const modelError = error.modelError;
        if (modelError.code === 'ContextWindowExceeded' && removeOldest(request)) {
          attempts = 0;
          continue;
        }
        const retry = decideRetry(this.#retry, modelError, attempts);
        if (retry.kind === 'stop')
          throw new CompactionFailure('Model', modelError);
        if (this.#retryWait === null)
          throw new CompactionFailure('InvalidBudget');
        try {
          await this.#retryWait.wait(retry.delay_ms, signal);
        } catch (waitError) {
          if (waitError instanceof RunError && waitError.code === 'Model' && waitError.modelError !== undefined) {
            throw new CompactionFailure('Model', waitError.modelError);
          }
          throw new CompactionFailure('InvalidBudget');
        }
      }
    }
  }
}

export function validateCompactPrompt(prompt: string): void {
  if (rustTrim(prompt) === '' || utf8Length(prompt) > 32n * 1024n || [...prompt].some(character => /\p{Cc}/u.test(character) && !['\n', '\r', '\t'].includes(character))) {
    throw new CompactionFailure('InvalidOutput');
  }
}
