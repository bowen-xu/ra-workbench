// Original responses_metadata.rs, c54f796; Codex e363b08c window/metadata contract, Apache-2.0, Copyright 2025 OpenAI.
import { ModelError, type CapturedHistoryRef } from '@research-assistant/agent-core/model';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';

export interface CapturedInputItem {
  readonly item_id: string;
  readonly input_index: bigint;
  readonly native: boolean;
}

export interface CapturedResponsesInput {
  readonly request_id: string;
  readonly sampling: boolean;
  readonly authority_items: bigint;
  readonly text_compaction: boolean;
  readonly history: CapturedHistoryRef | null;
  readonly items: readonly CapturedInputItem[];
  readonly users: readonly CapturedInputItem[];
}

export class ResponsesInputKind {
  static readonly Sampling = new ResponsesInputKind('Sampling', null, false);
  static readonly TextCompaction = new ResponsesInputKind('TextCompaction', null, true);
  private constructor(readonly kind: 'Sampling' | 'TextCompaction' | 'Scoped', readonly authority_items: bigint | null, readonly text_compaction: boolean) { }
  static Scoped(authorityItems: bigint, textCompaction: boolean) {
    return new ResponsesInputKind('Scoped', authorityItems, textCompaction);
  }
  authorityItems(): bigint | null {
    return this.kind === 'Scoped' ? this.authority_items : null;
  }
  textCompaction(): boolean {
    return this.kind === 'TextCompaction' || this.kind === 'Scoped' && this.text_compaction;
  }
}

export interface PreparedResponsesInput {
  readonly input: readonly JsonValue[];
  readonly metadata: ResponsesRequestMetadata | null;
}

export class ResponsesRequestMetadata {
  constructor(readonly conversation: string, readonly turn: string, readonly window_number: bigint) {
    if (isNilUuid(conversation) || isNilUuid(turn)) {
      throw new ModelError('InvalidRequest');
    }
  }
  static new(conversation: string, turn: string, windowNumber: bigint) {
    return new ResponsesRequestMetadata(conversation, turn, windowNumber);
  }
  windowId() {
    return `${this.conversation}:${this.window_number}`;
  }
  applyBody(body: Record<string, JsonValue>): void {
    body.prompt_cache_key = this.conversation;
    body.client_metadata = {
      thread_id: this.conversation,
      turn_id: this.turn,
      'x-codex-window-id': this.windowId(),
    };
  }
  applyHeaders(request: Request): void {
    try {
      request.headers.set('x-codex-window-id', this.windowId());
    } catch {
      throw new ModelError('InvalidRequest');
    }
  }
}
