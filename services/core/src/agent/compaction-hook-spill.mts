// Original compaction_hook_spill.rs, c54f796; adapted from OpenAI Codex e363b08c output_spill.rs, Apache-2.0, Copyright 2025 OpenAI.
import { compaction_hooks as hooks } from '@research-assistant/agent-core/context';
import type { ModelIdentity } from '@research-assistant/agent-core/protocol';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import { ownedValueEqual, rustTrim, utf8Length } from '@research-assistant/agent-core/primitives';
import type { HookSpillStore } from './compaction-hook-spill/store.mts';

export * as file from './compaction-hook-spill/file.mts';
export * as native from './compaction-hook-spill/native.mts';
export * as tool from './compaction-hook-spill/tool.mts';
export type HookSpillFuture = Promise<string>;
export type HookSpillReceiptFuture = Promise<void>;
export type HookArtifactReadFuture = Promise<HookArtifactSlice>;
export type HookArtifactAuthority = (submission: SubmissionRecord) => void | Promise<void>;

export interface HookArtifactRead {
  readonly submission: SubmissionRecord;
  readonly through: bigint;
  readonly artifact_id: string;
  readonly offset: bigint;
  readonly limit: bigint;
}

export interface HookArtifactSlice {
  readonly text: string;
  readonly total_bytes: bigint;
  readonly next_offset: bigint | null;
  readonly sha256: string;
}

export interface HookArtifactReader {
  read(request: HookArtifactRead, authority: HookArtifactAuthority): Promise<HookArtifactSlice>;
}
export { HookSpillStore } from './compaction-hook-spill/store.mts';

export class HookContextBudget {
  private constructor(readonly model: ModelIdentity, readonly inline_bytes: bigint) { }
  static new(model: ModelIdentity, inlineBytes: bigint) {
    if (inlineBytes < 256n || inlineBytes > 1024n * 1024n || rustTrim(model.providerId) === '' || rustTrim(model.modelId) === '') {
      throw new hooks.HookContextError();
    }
    return new HookContextBudget(structuredClone(model), inlineBytes);
  }
  wrap(model: ModelIdentity, inner: hooks.CompactionHooks, store: HookSpillStore): hooks.CompactionHooks {
    if (!ownedValueEqual(this.model, model))
      throw new hooks.HookContextError();
    return new SpillingCompactionHooks(inner, store, structuredClone(this.model), this.inline_bytes);
  }
}

export class SpillingCompactionHooks extends hooks.CompactionHooks {
  constructor(readonly inner: hooks.CompactionHooks, readonly store: HookSpillStore, readonly model: ModelIdentity, readonly inline_bytes: bigint) {
    super();
    HookContextBudget.new(model, inline_bytes);
  }
  static new(inner: hooks.CompactionHooks, store: HookSpillStore, model: ModelIdentity, inlineBytes: bigint) {
    return new SpillingCompactionHooks(inner, store, model, inlineBytes);
  }
  async prepare(request: hooks.CompactionHookRequest, result: hooks.CompactionHookResult): Promise<hooks.CompactionHookResult> {
    if (!ownedValueEqual(request.model, this.model)) {
      throw new hooks.HookContextError();
    }
    const prepared = await this.inner.prepareContext(structuredClone(request), result);
    if (prepared.additional_contexts.length === 0)
      return prepared;
    if (request.stage !== 'sessionStartCompact' || !['continue', 'stop'].includes(prepared.outcome) || prepared.additional_contexts.length > 256 || prepared.additional_contexts.reduce((bytes, text) => bytes + utf8Length(text), 0n) > 32n * 1024n * 1024n) {
      throw new hooks.HookContextError();
    }
    const share = 1024n * 1024n / BigInt(prepared.additional_contexts.length);
    const budget = this.inline_bytes < share ? this.inline_bytes : share;
    const contexts: string[] = [];
    for (const text of prepared.additional_contexts) {
      if (utf8Length(text) <= budget) {
        contexts.push(text);
        continue;
      }
      const locator = await this.store.save(structuredClone(request), text);
      const context = preview(text, locator, budget);
      await this.store.recordPreview(structuredClone(request), locator, context);
      contexts.push(context);
    }
    return { ...prepared, additional_contexts: contexts };
  }
  notify(...args: Parameters<hooks.CompactionHooks['notify']>) {
    return this.inner.notify(...args);
  }
  run(...args: Parameters<hooks.CompactionHooks['run']>) {
    return this.inner.run(...args);
  }
  override runWithContext(...args: Parameters<hooks.CompactionHooks['runWithContext']>) {
    return this.inner.runWithContext(...args);
  }
  override handlerIds(...args: Parameters<hooks.CompactionHooks['handlerIds']>) {
    return this.inner.handlerIds(...args);
  }
  override handlerIdsFor(...args: Parameters<hooks.CompactionHooks['handlerIdsFor']>) {
    return this.inner.handlerIdsFor(...args);
  }
  override validateRequest(...args: Parameters<hooks.CompactionHooks['validateRequest']>) {
    return this.inner.validateRequest(...args);
  }
  override runWithHandlerObserver(...args: Parameters<hooks.CompactionHooks['runWithHandlerObserver']>) {
    return this.inner.runWithHandlerObserver(...args);
  }
  override prepareContext(request: hooks.CompactionHookRequest, result: hooks.CompactionHookResult) {
    return this.prepare(request, result);
  }
}

export function preview(text: string, locator: string, budget: bigint): string {
  if (locator === '' || /[\n\r\0]/u.test(locator))
    throw new hooks.HookContextError();
  const marker = '\n… hook output truncated …\n';
  const footer = `\n\nFull hook output saved to: ${locator}`;
  const remaining = budget - utf8Length(marker) - utf8Length(footer);
  if (remaining < 0n)
    throw new hooks.HookContextError();
  const bytes = Buffer.from(text);
  let head = Number(remaining / 2n);
  while (!charBoundary(bytes, head))
    head--;
  let tail = Math.max(0, bytes.length - (Number(remaining) - head));
  while (!charBoundary(bytes, tail))
    tail++;
  return bytes.subarray(0, head).toString('utf8') + marker + bytes.subarray(tail).toString('utf8') + footer;
}

export function charBoundary(bytes: Uint8Array, index: number): boolean {
  const byte = bytes[index];
  return Number.isInteger(index) && index >= 0 && index <= bytes.length && (index === bytes.length || byte !== undefined && (byte & 0xc0) !== 0x80);
}
