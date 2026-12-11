// Original authoritative workspace-scoped registry. Admission closes before cancellation and unresolved results stay owned.
import { randomUUID } from 'node:crypto';
import { validateManifest, type WorkspaceIdentity } from '@research-assistant/agent-core/workspace';
import { AsyncMutex } from '../../storage/synchronization.mts';
import { ProcessError } from '../process.mts';
import { ProcessSession, type ProcessCancellation } from './session.mts';
import type { TerminalSize } from './pty.mts';

const MESSAGES = {
  Invalid: 'invalid process scope',
  NotFound: 'process is absent or belongs to another scope',
  Closing: 'process registry is closing',
  Capacity: 'process registry is full',
  Busy: 'process still owns pending work',
  Unavailable: 'process registry unavailable',
};

export class ProcessRegistryError extends Error {
  constructor(readonly kind: keyof typeof MESSAGES | 'Process', readonly original?: ProcessError) {
    super(kind === 'Process' ? original!.message : MESSAGES[kind], original === undefined ? undefined : { cause: original });
    this.name = 'ProcessRegistryError';
  }
}

interface Entry {
  scope: WorkspaceIdentity;
  session: ProcessSession;
  mutex: AsyncMutex<ProcessSession>;
  busy: number;
  cancel: ProcessCancellation;
}

interface PendingStart {
  readonly scope: WorkspaceIdentity;
  readonly settled: Promise<void>;
  closeOnArrival: boolean;
  cancelOnArrival: boolean;
  published: boolean;
}
const same = (a: WorkspaceIdentity, b: WorkspaceIdentity) => a.lease_id === b.lease_id && a.conversation_id === b.conversation_id && a.turn_id === b.turn_id && a.environment_id === b.environment_id;
const turnKey = (conversation: string, turn: string) => conversation + '\0' + turn;

export class ProcessRegistry implements Disposable {
  private closing = false;
  private readonly pending = new Map<symbol, PendingStart>();
  private readonly finishingTurns = new Map<string, Promise<void>>();
  private readonly entries = new Map<string, Entry>();
  private readonly activeTurns = new Set<string>();
  ensureScopeEmpty(scope: WorkspaceIdentity) {
    if ([...this.entries.values()].some(entry => same(entry.scope, scope)) || [...this.pending.values()].some(entry => same(entry.scope, scope))) {
      throw new ProcessRegistryError('Busy');
    }
  }
  beginTurn(conversation: string, turn: string) {
    if (conversation === '00000000-0000-0000-0000-000000000000' || turn === '00000000-0000-0000-0000-000000000000') {
      throw new ProcessRegistryError('Invalid');
    }
    if (this.closing)
      throw new ProcessRegistryError('Closing');
    if (this.activeTurns.size >= 128)
      throw new ProcessRegistryError('Capacity');
    const key = turnKey(conversation, turn);
    if (this.activeTurns.has(key) || this.finishingTurns.has(key) || [...this.pending.values()].some(entry => turnKey(entry.scope.conversation_id, entry.scope.turn_id) === key && entry.closeOnArrival)) {
      throw new ProcessRegistryError('Busy');
    }
    this.activeTurns.add(key);
  }
  stopTurn(conversation: string, turn: string) {
    this.activeTurns.delete(turnKey(conversation, turn));
    for (const entry of this.pending.values()) {
      if (entry.scope.conversation_id === conversation && entry.scope.turn_id === turn) {
        entry.closeOnArrival = true;
        entry.cancelOnArrival = true;
      }
    }
    for (const entry of this.entries.values()) {
      if (entry.scope.conversation_id === conversation && entry.scope.turn_id === turn) {
        entry.cancel.cancel();
      }
    }
  }
  finishTurn(conversation: string, turn: string): Promise<void> {
    this.stopTurn(conversation, turn);
    const key = turnKey(conversation, turn), existing = this.finishingTurns.get(key);
    if (existing)
      return existing;
    let owned!: Promise<void>;
    owned = this.finishTurnOwned(conversation, turn).finally(() => {
      if (this.finishingTurns.get(key) === owned)
        this.finishingTurns.delete(key);
    });
    this.finishingTurns.set(key, owned);
    return owned;
  }
  private async finishTurnOwned(conversation: string, turn: string): Promise<void> {
    await Promise.all([...this.pending.values()].filter(entry => entry.scope.conversation_id === conversation && entry.scope.turn_id === turn).map(entry => entry.settled));
    const entries = [...this.entries.values()].filter(entry => entry.scope.conversation_id === conversation && entry.scope.turn_id === turn);
    for (const entry of entries)
      entry.cancel.cancel();
    let failed = false;
    for (const entry of entries) {
      await this.lock(entry, async (session) => {
        try {
          await session.finish();
          if (!session.safelyFinished())
            failed = true;
        } catch {
          failed = true;
        }
      });
    }
    if (failed)
      throw new ProcessRegistryError('Busy');
  }
  async start(scope: WorkspaceIdentity, launch: () => ProcessSession | Promise<ProcessSession>): Promise<string> {
    try {
      validateManifest({
        schema_version: 1,
        identity: scope,
        files: [],
      });
    } catch {
      throw new ProcessRegistryError('Invalid');
    }
    if (this.closing)
      throw new ProcessRegistryError('Closing');
    if (this.entries.size + [...this.pending.values()].filter(entry => !entry.published).length >= 16) {
      throw new ProcessRegistryError('Capacity');
    }
    if ([...this.entries.values()].some(entry => entry.scope.lease_id === scope.lease_id) || [...this.pending.values()].some(entry => entry.scope.lease_id === scope.lease_id)) {
      throw new ProcessRegistryError('Busy');
    }
    const key = turnKey(scope.conversation_id, scope.turn_id);
    if (!this.activeTurns.has(key) || this.finishingTurns.has(key)) {
      throw new ProcessRegistryError('Closing');
    }
    let settle!: () => void;
    const token = Symbol('process admission');
    const pending: PendingStart = {
      scope: structuredClone(scope),
      settled: new Promise<void>(resolve => {
        settle = resolve;
      }),
      closeOnArrival: false,
      cancelOnArrival: false,
      published: false,
    };
    // Original Mutex admission is reserved before the Node file/marker operation can await.
    this.pending.set(token, pending);
    try {
      const session = await launch();
      const id = randomUUID();
      const entry: Entry = {
        scope: pending.scope,
        session,
        mutex: new AsyncMutex(session),
        busy: 0,
        cancel: session.cancellation(),
      };
      this.entries.set(id, entry);
      pending.published = true;
      if (pending.closeOnArrival || this.closing || !this.activeTurns.has(key)) {
        // A late resource never escapes the registry. Keep an unresolved owner counted for recovery.
        entry.cancel.cancel();
        await session.finish();
        if (!session.safelyFinished())
          throw new ProcessRegistryError('Busy');
        this.entries.delete(id);
        throw new ProcessRegistryError('Closing');
      }
      if (pending.cancelOnArrival)
        entry.cancel.cancel();
      return id;
    } catch (cause) {
      throw cause instanceof ProcessError ? new ProcessRegistryError('Process', cause) : cause;
    } finally {
      this.pending.delete(token);
      settle();
    }
  }
  private entry(scope: WorkspaceIdentity, id: string) {
    const value = this.entries.get(id);
    if (!value || !same(value.scope, scope))
      throw new ProcessRegistryError('NotFound');
    return value;
  }
  private async lock<T>(entry: Entry, action: (session: ProcessSession) => Promise<T>) {
    entry.busy++;
    try {
      return await entry.mutex.run(action);
    } catch (cause) {
      throw cause instanceof ProcessError ? new ProcessRegistryError('Process', cause) : cause;
    } finally {
      entry.busy--;
    }
  }
  poll(scope: WorkspaceIdentity, id: string, intervalMs: number) {
    return this.lock(this.entry(scope, id), session => session.poll(intervalMs));
  }
  write(scope: WorkspaceIdentity, id: string, bytes: Uint8Array) {
    if (bytes.length > 64 * 1024)
      throw new ProcessRegistryError('Invalid');
    return this.lock(this.entry(scope, id), session => session.write(bytes));
  }
  closeInput(scope: WorkspaceIdentity, id: string) {
    return this.lock(this.entry(scope, id), async (session) => session.closeInput());
  }
  resize(scope: WorkspaceIdentity, id: string, size: TerminalSize) {
    return this.lock(this.entry(scope, id), session => session.resize(size));
  }
  interrupt(scope: WorkspaceIdentity, id: string) {
    return this.lock(this.entry(scope, id), session => session.interrupt());
  }
  cancel(scope: WorkspaceIdentity, id: string) {
    this.entry(scope, id).cancel.cancel();
  }
  cancelTurn(conversation: string, turn: string) {
    for (const pending of this.pending.values()) {
      if (pending.scope.conversation_id === conversation && pending.scope.turn_id === turn) {
        pending.cancelOnArrival = true;
      }
    }
    for (const entry of this.entries.values()) {
      if (entry.scope.conversation_id === conversation && entry.scope.turn_id === turn) {
        entry.cancel.cancel();
      }
    }
  }
  forget(scope: WorkspaceIdentity, id: string) {
    const entry = this.entry(scope, id);
    if (entry.busy !== 0 || !entry.session.safelyFinished()) {
      throw new ProcessRegistryError('Busy');
    }
    this.entries.delete(id);
  }
  beginShutdown() {
    this.closing = true;
    this.activeTurns.clear();
    for (const pending of this.pending.values()) {
      pending.closeOnArrival = true;
      pending.cancelOnArrival = true;
    }
    for (const entry of this.entries.values())
      entry.cancel.cancel();
  }
  async shutdown() {
    this.beginShutdown();
    await Promise.all([...this.pending.values()].map(entry => entry.settled));
    const entries = [...this.entries.values()];
    let failed = false;
    for (const entry of entries) {
      await this.lock(entry, async (session) => {
        try {
          await session.finish();
          if (!session.safelyFinished())
            failed = true;
        } catch {
          failed = true;
        }
      });
    }
    if (failed)
      throw new ProcessRegistryError('Busy');
    this.entries.clear();
  }
  [Symbol.dispose]() {
    try {
      this.beginShutdown();
    } catch { }
  }
}
