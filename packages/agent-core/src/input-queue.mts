// Port of input_queue.rs at Workbench c54f79601cc6bd5fb778b939535a4ef95dd32d70.
// Hosts retain atomic durable CAS/receipts and conversation authorization.
import type { UserInput } from '@research-assistant/agent-api';
import { validateUserInput } from '@research-assistant/agent-api';
import type { ConversationBinding } from './conversation/catalog.mts';
import { normalizeUuid } from './conversation/identity.mts';
import { isNilUuid, rustTrim, utf8Length } from './primitives.mts';

export interface QueuedInput {
  readonly id: string;
  readonly text: string;
  readonly userInput: readonly UserInput[];
  readonly origin: ConversationBinding | null;
}
export type QueueEdit = {
  readonly kind: 'add';
  readonly input: QueuedInput;
} | {
  readonly kind: 'restore';
  readonly input: QueuedInput;
  readonly sourceId: string;
  readonly index: bigint;
  readonly paused: boolean;
} | {
  readonly kind: 'update';
  readonly id: string;
  readonly text: string;
  readonly userInput: readonly UserInput[];
} | {
  readonly kind: 'remove' | 'pauseInput' | 'resumeInput' | 'prepare' | 'admitted' | 'release';
  readonly id: string;
} | {
  readonly kind: 'reorder';
  readonly ids: readonly string[];
} | {
  readonly kind: 'pause' | 'resume';
};
const MESSAGES = {
  Invalid: 'invalid queue input or order',
  Conflict: 'queue revision or input identity conflicts',
  Busy: 'input is being prepared',
  Paused: 'queue is paused',
  Capacity: 'queue capacity reached',
} as const;

export class QueueError extends Error {
  readonly code: keyof typeof MESSAGES;
  constructor(code: QueueError['code']) {
    super(MESSAGES[code]);
    this.name = 'QueueError';
    this.code = code;
  }
}
const U64_MAX = (1n << 64n) - 1n;

export class InputQueue {
  readonly #conversationId: string;
  #revision = 0n;
  #paused = false;
  #pausedInputs = new Set<string>();
  #inputs: QueuedInput[] = [];
  #preparing: string | null = null;
  constructor(conversationId: string) {
    if (isNilUuid(conversationId))
      throw new QueueError('Invalid');
    this.#conversationId = conversationId;
  }
  static new(conversationId: string): InputQueue {
    return new InputQueue(conversationId);
  }
  conversationId(): string {
    return this.#conversationId;
  }
  revision(): bigint {
    return this.#revision;
  }
  paused(): boolean {
    return this.#paused;
  }
  inputs(): readonly QueuedInput[] {
    return this.#inputs;
  }
  preparing(): string | null {
    return this.#preparing;
  }
  inputPaused(id: string): boolean {
    return this.#pausedInputs.has(id);
  }
  nextInput(): QueuedInput | null {
    return this.#inputs.find(input => !this.inputPaused(input.id)) ?? null;
  }
  static restore(conversationId: string, revision: bigint, paused: boolean, inputs: readonly QueuedInput[], preparing: string | null): InputQueue {
    return InputQueue.restoreWithPausedInputs(conversationId, revision, paused, inputs, preparing, []);
  }
  static restoreWithPausedInputs(conversationId: string, revision: bigint, paused: boolean, inputs: readonly QueuedInput[], preparing: string | null, pausedInputs: readonly string[]): InputQueue {
    const queue = new InputQueue(conversationId);
    if (inputs.length > 64)
      throw new QueueError('Capacity');
    const ids = new Set<string>();
    for (const input of inputs) {
      validateQueuedInput(input);
      if (ids.has(input.id))
        throw new QueueError('Invalid');
      ids.add(input.id);
    }
    for (const id of pausedInputs) {
      if (!ids.has(id) || queue.#pausedInputs.has(id))
        throw new QueueError('Invalid');
      queue.#pausedInputs.add(id);
    }
    queue.#inputs = structuredClone(inputs) as QueuedInput[];
    if (preparing !== null && preparing !== queue.nextInput()?.id) {
      throw new QueueError('Invalid');
    }
    queue.#revision = revision;
    queue.#paused = paused;
    queue.#preparing = preparing;
    return queue;
  }
  clone(): InputQueue {
    const queue = new InputQueue(this.#conversationId);
    queue.#revision = this.#revision;
    queue.#paused = this.#paused;
    queue.#pausedInputs = new Set(this.#pausedInputs);
    queue.#inputs = structuredClone(this.#inputs);
    queue.#preparing = this.#preparing;
    return queue;
  }
  equals(other: InputQueue): boolean {
    return this.#conversationId === other.#conversationId && this.#revision === other.#revision && this.#paused === other.#paused && this.#preparing === other.#preparing && this.#pausedInputs.size === other.#pausedInputs.size && [...this.#pausedInputs].every(id => other.#pausedInputs.has(id)) && equalValue(this.#inputs, other.#inputs);
  }
  /** Rejection never mutates the original snapshot; the host performs the durable CAS. */
  apply(expectedRevision: bigint, edit: QueueEdit): InputQueue {
    if (expectedRevision !== this.#revision)
      throw new QueueError('Conflict');
    const next = this.clone();
    next.change(edit);
    if (this.#revision === U64_MAX)
      throw new QueueError('Capacity');
    next.#revision = this.#revision + 1n;
    return next;
  }
  private change(edit: QueueEdit): void {
    switch (edit.kind) {
      case 'restore': {
        if (isNilUuid(edit.sourceId) || edit.index > 64n || edit.index < 0n) {
          throw new QueueError('Invalid');
        }
        if (this.#preparing !== null)
          throw new QueueError('Busy');
        if (this.#inputs.some(input => input.id === edit.sourceId)) {
          throw new QueueError('Conflict');
        }
        this.change({ kind: 'add', input: edit.input });
        const input = this.#inputs.pop();
        if (input === undefined)
          throw new QueueError('Invalid');
        if (edit.paused)
          this.#pausedInputs.add(input.id);
        this.#inputs.splice(Math.min(Number(edit.index), this.#inputs.length), 0, input);
        return;
      }
      case 'add':
        validateQueuedInput(edit.input);
        if (this.#inputs.some(item => item.id === edit.input.id)) {
          throw new QueueError('Conflict');
        }
        if (this.#inputs.length >= 64)
          throw new QueueError('Capacity');
        this.#inputs.push(structuredClone(edit.input));
        return;
      case 'update': {
        this.editable(edit.id);
        const index = this.index(edit.id), old = this.#inputs[index];
        if (old === undefined)
          throw new QueueError('Conflict');
        const input = {
          origin: structuredClone(old.origin),
          id: edit.id,
          text: edit.text,
          userInput: structuredClone(edit.userInput),
        };
        validateQueuedInput(input);
        this.#inputs[index] = input;
        return;
      }
      case 'remove':
        this.editable(edit.id);
        this.#inputs.splice(this.index(edit.id), 1);
        this.#pausedInputs.delete(edit.id);
        return;
      case 'reorder':
        if (this.#preparing !== null)
          throw new QueueError('Busy');
        if (edit.ids.length !== this.#inputs.length || new Set(edit.ids).size !== edit.ids.length) {
          throw new QueueError('Invalid');
        }
        this.#inputs = edit.ids.map(id => {
          const input = this.#inputs[this.index(id)];
          if (input === undefined)
            throw new QueueError('Conflict');
          return structuredClone(input);
        });
        return;
      case 'pause':
        this.#paused = true;
        return;
      case 'pauseInput':
        this.editable(edit.id);
        this.index(edit.id);
        this.#pausedInputs.add(edit.id);
        return;
      case 'resumeInput':
        if (this.#preparing !== null)
          throw new QueueError('Busy');
        this.editable(edit.id);
        this.index(edit.id);
        if (this.#paused) {
          for (const input of this.#inputs)
            this.#pausedInputs.add(input.id);
          this.#paused = false;
        }
        this.#pausedInputs.delete(edit.id);
        return;
      case 'resume':
        if (this.#preparing !== null)
          throw new QueueError('Busy');
        this.#paused = false;
        return;
      case 'prepare':
        if (this.#paused)
          throw new QueueError('Paused');
        if (this.#preparing !== null)
          throw new QueueError('Busy');
        if (this.inputPaused(edit.id))
          throw new QueueError('Paused');
        if (this.nextInput()?.id !== edit.id)
          throw new QueueError('Conflict');
        this.#preparing = edit.id;
        return;
      case 'admitted':
      case 'release':
        if (this.#preparing !== edit.id)
          throw new QueueError('Conflict');
        if (edit.kind === 'admitted') {
          this.#inputs.splice(this.index(edit.id), 1);
          this.#pausedInputs.delete(edit.id);
        } else {
          this.#paused = true;
        }
        this.#preparing = null;
        return;
    }
  }
  private index(id: string): number {
    const index = this.#inputs.findIndex(input => input.id === id);
    if (index < 0)
      throw new QueueError('Conflict');
    return index;
  }
  private editable(id: string): void {
    if (this.#preparing === id)
      throw new QueueError('Busy');
  }
}

function validateQueuedInput(input: QueuedInput): void {
  try {
    validateUserInput(input.userInput, input.text);
  } catch {
    throw new QueueError('Invalid');
  }
  if (isNilUuid(input.id) || rustTrim(input.text) === '' || utf8Length(input.text) > 65536n) {
    throw new QueueError('Invalid');
  }
  if (input.origin !== null) {
    try {
      if (isNilUuid(normalizeUuid(input.origin.resourceId))) {
        throw new QueueError('Invalid');
      }
    } catch {
      throw new QueueError('Invalid');
    }
  }
}

function equalValue(left: unknown, right: unknown): boolean {
  if (left === right)
    return true;
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') {
    return false;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((item, index) => equalValue(item, right[index]));
  }
  const a = left as Record<string, unknown>;
  const b = right as Record<string, unknown>;
  return Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(key => Object.hasOwn(b, key) && equalValue(a[key], b[key]));
}
