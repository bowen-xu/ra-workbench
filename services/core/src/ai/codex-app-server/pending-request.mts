// Original core/ai/codex_app_server/pending_request.rs, Workbench c54f796.
import { AiError } from '../error.mts';

export interface PendingSender {
  resolve(value: unknown): void;
  reject(cause: AiError): void;
}
export type Pending = Map<bigint, PendingSender>;

export class PendingRequest implements Disposable {
  private constructor(private readonly pending: Pending, readonly id: bigint) { }
  static register(pending: Pending, id: bigint, sender: PendingSender): PendingRequest {
    if (pending.has(id))
      throw new AiError('TemporaryUnavailable');
    pending.set(id, sender);
    return new PendingRequest(pending, id);
  }
  [Symbol.dispose](): void {
    this.pending.delete(this.id);
  }
}
