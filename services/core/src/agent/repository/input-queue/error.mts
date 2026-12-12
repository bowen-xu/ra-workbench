// Original input_queue.rs storage error; one constructor shared by repository and authorization.
import type { QueueError } from '@research-assistant/agent-core/input-queue';

const MESSAGES = {
  Storage: 'queue storage unavailable',
  Closed: 'queue conversation unavailable',
  Corrupt: 'invalid persisted queue',
} as const;

export class QueueStorageError extends Error {
  constructor(readonly kind: keyof typeof MESSAGES | 'Queue', readonly queueError?: QueueError) {
    super(kind === 'Queue' ? queueError?.message : MESSAGES[kind]);
    this.name = 'QueueStorageError';
  }
  get code() {
    return this.kind;
  }
  static fromQueue(error: QueueError): QueueStorageError {
    return new QueueStorageError('Queue', error);
  }
}
