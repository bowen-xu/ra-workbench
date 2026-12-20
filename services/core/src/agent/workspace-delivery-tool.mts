// Original workspace_delivery_tool: waiter loss never proves a dispatched write failed.
import { randomUUID } from 'node:crypto';
import { defineSerde, type Serde } from '@research-assistant/workbench-backend-sdk/serde';
import { decodeJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { ownedValueEqual } from '@research-assistant/agent-core/primitives';
import { RuntimeEvents, type ApplicationEventTransport } from '../runtime-events.mts';
import type { AppStore } from '../storage/index.mts';
import { Confirmation, ConfirmationSerde, Scope, ScopeSerde } from './workspace-commands.mts';

export const NAME = 'research_deliver_files';

export interface Request {
  requestId: string;
  scope: Scope;
  turnId: string;
  binding: Confirmation;
}
export const RequestSerde = defineSerde<Request>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    requestId: { shape: { kind: 'uuid' } },
    scope: { shape: { kind: 'ref', resolve: () => ScopeSerde.shape } },
    turnId: { shape: { kind: 'uuid' } },
    binding: { shape: { kind: 'ref', resolve: () => ConfirmationSerde.shape } },
  },
});

export interface ResultInput {
  request: Request;
  complete: boolean;
  message: string;
}
export const ResultInputSerde = defineSerde<ResultInput>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    request: { shape: RequestSerde.shape },
    complete: { shape: { kind: 'bool' } },
    message: { shape: { kind: 'string' } },
  },
});

export interface SuccessorRequest {
  requestId: string;
  scope: Scope;
  turnId: string;
  generation: number;
  predecessorDeliveryId: string;
  leaseId: string;
}
export const SuccessorRequestSerde = defineSerde<SuccessorRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    requestId: { shape: { kind: 'uuid' } },
    scope: { shape: { kind: 'ref', resolve: () => ScopeSerde.shape } },
    turnId: { shape: { kind: 'uuid' } },
    generation: { shape: { kind: 'u32' } },
    predecessorDeliveryId: { shape: { kind: 'uuid' } },
    leaseId: { shape: { kind: 'uuid' } },
  },
});

export interface SuccessorResult {
  request: SuccessorRequest;
  confirmation: Confirmation | null;
}
export const SuccessorResultSerde = defineSerde<SuccessorResult>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    request: { shape: SuccessorRequestSerde.shape },
    confirmation: { shape: { kind: 'option', item: { kind: 'ref', resolve: () => ConfirmationSerde.shape } } },
  },
});
type Received<T> = {
  kind: 'received';
  value: T;
} | {
  kind: 'closed';
};
/** Original single-use sender/receiver state; cancellation and expiry close only this channel. */
export class OneShot<T> {
  private readonly result: Promise<Received<T>>;
  private resolve!: (value: Received<T>) => void;
  private open = true;
  constructor() {
    this.result = new Promise(resolve => {
      this.resolve = resolve;
    });
  }
  send(value: T): boolean {
    if (!this.open)
      return false;
    this.open = false;
    this.resolve({ kind: 'received', value });
    return true;
  }
  close(): void {
    if (this.open) {
      this.open = false;
      this.resolve({ kind: 'closed' });
    }
  }
  async receive(timeoutMs: number): Promise<Received<T>> {
    const timer = setTimeout(() => this.close(), timeoutMs);
    try {
      return await this.result;
    } finally {
      clearTimeout(timer);
    }
  }
}

interface Pending {
  request: Request;
  sender: OneShot<ResultInput>;
}

interface PendingSuccessor {
  request: SuccessorRequest;
  sender: OneShot<SuccessorResult> | null;
  receiver: OneShot<SuccessorResult>;
}
/** Explicit original Drop owner. Host runner cancellation must call this real path, never a GC finalizer. */
export class PendingGuard<T> {
  private disposed = false;
  private readonly abort = () => this[Symbol.dispose]();
  constructor(private readonly registry: Map<string, T>, private readonly request: string, private readonly receiver: {
    close(): void;
  }, private readonly signal?: AbortSignal) {
    if (signal?.aborted) {
      this[Symbol.dispose]();
    } else {
      signal?.addEventListener('abort', this.abort, { once: true });
    }
  }
  [Symbol.dispose](): void {
    if (this.disposed)
      return;
    this.disposed = true;
    this.signal?.removeEventListener('abort', this.abort);
    this.registry.delete(this.request);
    this.receiver.close();
  }
}

function serialized<T>(serde: Serde<T>, value: T): unknown {
  try {
    return decodeJsonValue(serde.encode(value));
  } catch {
    return null;
  }
}

const DEFAULT_DELIVERY_REEMIT_MS: readonly number[] = [1000, 2000, 4000, 4000, 4000, 4000, 4000];

export class DeliveryTools {
  private readonly pending = new Map<string, Pending>();
  private readonly successors = new Map<string, PendingSuccessor>();
  private readonly deliveryReemitMs: readonly number[];
  constructor(private readonly events: RuntimeEvents | null = null, deliveryReemitMs: readonly number[] = DEFAULT_DELIVERY_REEMIT_MS) {
    this.deliveryReemitMs = deliveryReemitMs;
  }
  static forApp(app: ApplicationEventTransport): DeliveryTools {
    return DeliveryTools.forEvents(RuntimeEvents.forApp(app));
  }
  static forEvents(events: RuntimeEvents, deliveryReemitMs: readonly number[] = DEFAULT_DELIVERY_REEMIT_MS): DeliveryTools {
    return new DeliveryTools(events, deliveryReemitMs);
  }
  async requestSuccessor(request: SuccessorRequest, signal?: AbortSignal): Promise<Confirmation> {
    try {
      request.scope.validate();
    } catch {
      throw new Error('invalid successor scope');
    }
    const nil = '00000000-0000-0000-0000-000000000000';
    if ([request.requestId, request.turnId, request.leaseId, request.predecessorDeliveryId].includes(nil) || request.generation === 0 || request.generation > 2147483647) {
      throw new Error('invalid successor identity');
    }
    if (this.events === null)
      throw new Error('file owner unavailable');
    const channel = new OneShot<SuccessorResult>();
    if (this.successors.size >= 256 || this.successors.has(request.requestId)) {
      throw new Error('successor request already pending');
    }
    this.successors.set(request.requestId, {
      request: SuccessorRequestSerde.decode(SuccessorRequestSerde.encode(request)),
      sender: channel,
      receiver: channel,
    });
    const guard = new PendingGuard(this.successors, request.requestId, channel, signal);
    try {
      if (signal?.aborted) {
        throw new Error('successor result unknown; reconcile original preparation');
      }
      await this.events.emit('research-workspace-successor-workspace', decodeJsonValue(SuccessorRequestSerde.encode(request)));
      const result = await channel.receive(30000);
      if (result.kind === 'closed') {
        throw new Error('successor result unknown; reconcile original preparation');
      }
      if (result.value.confirmation === null) {
        throw new Error('successor preparation unconfirmed; reconcile original preparation');
      }
      return result.value.confirmation;
    } finally {
      guard[Symbol.dispose]();
    }
  }
  reportSuccessor(result: SuccessorResult): void {
    const entry = this.successors.get(result.request.requestId);
    if (entry === undefined)
      throw new Error('successor waiter expired');
    if (!ownedValueEqual(serialized(SuccessorRequestSerde, entry.request), serialized(SuccessorRequestSerde, result.request))) {
      throw new Error('successor request identity changed');
    }
    if (result.confirmation !== null) {
      let valid = true;
      try {
        result.confirmation.binding();
      } catch {
        valid = false;
      }
      if (!valid || result.confirmation.turnId !== entry.request.turnId || result.confirmation.leaseId !== entry.request.leaseId || !ownedValueEqual(serialized(ScopeSerde, result.confirmation.scope), serialized(ScopeSerde, entry.request.scope))) {
        throw new Error('successor confirmation identity changed');
      }
    }
    const sender = entry.sender;
    entry.sender = null;
    if (sender === null)
      throw new Error('successor already reported');
    if (!sender.send(result))
      throw new Error('successor waiter closed');
  }
  async deliver(scope: Scope, turnId: string, binding: Confirmation, signal?: AbortSignal): Promise<ResultInput> {
    let bindingValid = true;
    try {
      binding.binding();
    } catch {
      bindingValid = false;
    }
    if (binding.turnId !== turnId || !ownedValueEqual(serialized(ScopeSerde, binding.scope), serialized(ScopeSerde, scope)) || !bindingValid) {
      throw new Error('file delivery workspace identity changed');
    }
    if (this.events === null)
      throw new Error('file delivery host unavailable');
    const request: Request = {
      requestId: randomUUID(),
      scope,
      turnId,
      binding,
    };
    const channel = new OneShot<ResultInput>();
    this.pending.set(request.requestId, { request: RequestSerde.decode(RequestSerde.encode(request)), sender: channel });
    const guard = new PendingGuard(this.pending, request.requestId, channel, signal);
    try {
      if (signal?.aborted) {
        throw new Error('File delivery result unknown. Reconcile the original operation; do not replay the patch.');
      }
      const payload = decodeJsonValue(RequestSerde.encode(request));
      try {
        await this.events.emit('research-workspace-file-delivery', payload);
      } catch {
        throw new Error('file delivery host unavailable');
      }
      // A renderer reloading or briefly re-subscribing during a long turn can
      // miss the initial fire-and-forget broadcast. Re-emit the exact same
      // idempotent requestId on a bounded backoff while the waiter stays open;
      // the file owner deduplicates active/completed requestIds safely.
      let reemitIndex = 0;
      let reemitTimer: ReturnType<typeof setTimeout> | undefined;
      let stopped = false;
      const scheduleReemit = (): void => {
        if (stopped || signal?.aborted || !this.pending.has(request.requestId) || reemitIndex >= this.deliveryReemitMs.length) {
          return;
        }
        const delayMs = this.deliveryReemitMs[reemitIndex++]!;
        reemitTimer = setTimeout(() => {
          reemitTimer = undefined;
          if (stopped || signal?.aborted || !this.pending.has(request.requestId))
            return;
          void this.events?.emit('research-workspace-file-delivery', payload).catch(() => undefined);
          scheduleReemit();
        }, delayMs);
        reemitTimer.unref?.();
      };
      scheduleReemit();
      let result: Received<ResultInput>;
      try {
        result = await channel.receive(30000);
      } finally {
        stopped = true;
        if (reemitTimer !== undefined)
          clearTimeout(reemitTimer);
      }
      if (result.kind === 'closed') {
        throw new Error('File delivery result unknown. Reconcile the original operation; do not replay the patch.');
      }
      this.pending.delete(request.requestId);
      return result.value;
    } finally {
      guard[Symbol.dispose]();
    }
  }
  report(result: ResultInput): void {
    if (Buffer.byteLength(result.message) > 4096) {
      throw new Error('file delivery result too large');
    }
    const entry = this.pending.get(result.request.requestId);
    if (entry === undefined)
      throw new Error('file delivery waiter expired');
    if (!ownedValueEqual(serialized(RequestSerde, entry.request), serialized(RequestSerde, result.request))) {
      throw new Error('file delivery identity changed');
    }
    this.pending.delete(result.request.requestId);
    if (!entry.sender.send(result))
      throw new Error('file delivery waiter closed');
  }
  [Symbol.asyncDispose](): Promise<void> {
    for (const entry of this.pending.values())
      entry.sender.close();
    this.pending.clear();
    for (const entry of this.successors.values())
      entry.receiver.close();
    this.successors.clear();
    return Promise.resolve();
  }
}

export function agentReportWorkspaceSuccessor(store: AppStore, result: SuccessorResult): void {
  store.workspaceDeliveryTools().reportSuccessor(result);
}

export function agentReportWorkspaceFileDelivery(store: AppStore, result: ResultInput): void {
  store.workspaceDeliveryTools().report(result);
}
