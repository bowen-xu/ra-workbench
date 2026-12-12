// Original repository/sqlite_store.rs, c54f796: one shared registry per application Database.
import { randomUUID } from 'node:crypto';
import { StoreError, type ConversationStore, type HistoryPage, type HistoryQuery, type WriterLease } from '@research-assistant/agent-core/conversation';
import { AgentEvent, decodeAgentEvent } from '@research-assistant/agent-core/protocol';
import { rustTrim } from '@research-assistant/agent-core/primitives';
import type { Connection } from '../../storage/connection.mts';
import { AsyncMutex } from '../../storage/synchronization.mts';
import { Database } from '../../data-interface/database.mts';
import { JournalCommand } from '../../data-interface/journal/command.mts';
import { JournalError, agentEventCodec, integer, writeBatch, readHistory, type JournalCodec } from './journal.mts';

interface Pending<Item> {
  state: 'unopened' | 'new' | 'existing';
  readonly items: Item[];
  count: bigint;
  batchId: string;
  acceptedAtMs: bigint;
}

interface Writer<Item> {
  readonly lease: WriterLease;
  active: boolean;
  readonly pending: AsyncMutex<Pending<Item>>;
}

async function withPending<Item, Value>(writer: Writer<Item>, operation: (pending: Pending<Item>) => Promise<Value>): Promise<Value> {
  const held = await writer.pending.acquire();
  try {
    return await operation(held.value);
  } finally {
    held.release();
  }
}
/** Original Ticket::drop: cancellation revokes jobs which have not won begin permission. */
class Ticket implements Disposable {
  canceled = false;
  [Symbol.dispose](): void {
    this.canceled = true;
  }
}
/** Owns both completion handlers even when the caller abandons its wait. The started worker retains all real locks. */
function awaitJob<Value>(job: Promise<Value>, ticket: Ticket, signal?: AbortSignal): Promise<Value> {
  return new Promise<Value>((resolve, reject) => {
    const abort = (): void => {
      ticket[Symbol.dispose]();
      reject(new DOMException('The operation was aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', abort, { once: true });
    void job.then(value => {
      signal?.removeEventListener('abort', abort);
      resolve(value);
    }, cause => {
      signal?.removeEventListener('abort', abort);
      reject(cause);
    });
    if (signal?.aborted)
      abort();
  }).finally(() => ticket[Symbol.dispose]());
}

export class SqliteConversationStore<Item = AgentEvent> implements ConversationStore<Item> {
  readonly connection: Database;
  readonly #writers = new Map<string, Writer<Item>>();
  readonly #jobs = new Set<Promise<unknown>>();
  constructor(connection: Database | Connection, readonly initialTitle: string, readonly codec: JournalCodec<Item> = agentEventCodec as unknown as JournalCodec<Item>) {
    if (rustTrim(initialTitle) === '' || [...initialTitle].length > 180) {
      throw new StoreError('InvalidBatch');
    }
    this.connection = connection instanceof Database ? connection : Database.forCompatibilityFixture(connection);
  }
  /** Copy through the registered item codec, retaining private event state and exact integer values. */
  cloneItem(item: Item): Item {
    return this.codec.decode(this.codec.encode(item));
  }
  #awaitJob<Value>(job: Promise<Value>, ticket: Ticket, signal?: AbortSignal): Promise<Value> {
    this.#jobs.add(job);
    void job.then(() => {
      this.#jobs.delete(job);
    }, () => {
      this.#jobs.delete(job);
    });
    return awaitJob(job, ticket, signal);
  }
  /** Original runtime-drop barrier: wait for the retained workers, including canceled callers. */
  async drain(): Promise<void> {
    while (this.#jobs.size !== 0)
      await Promise.allSettled([...this.#jobs]);
  }
  #writer(lease: WriterLease): Writer<Item> {
    const writer = this.#writers.get(lease.conversation_id);
    if (writer === undefined || writer.lease.writer_id !== lease.writer_id) {
      throw new StoreError('WriterConflict');
    }
    return writer;
  }
  /** The original private run is kept as a real owner entry for its original commit-race unit test. */
  async run<Value>(lease: WriterLease, operation: (db: Connection, pending: Pending<Item>) => Promise<Value>, signal?: AbortSignal): Promise<Value> {
    const writer = this.#writer(lease), ticket = new Ticket();
    const job = withPending(writer, async (pending) => {
      let guard;
      try {
        guard = await this.connection.lock();
      } catch (cause) {
        throw new StoreError('Persistence', { diagnostic: `conversation_id=${lease.conversation_id}: ${String(cause)}` });
      }
      try {
        // No await occurs between the ticket/active check and begin permission.
        if (ticket.canceled || !writer.active)
          throw new StoreError('WriterConflict');
        return await operation(guard.raw, pending);
      } finally {
        await guard.close();
      }
    });
    return this.#awaitJob(job, ticket, signal);
  }
  async #runPending<Value>(lease: WriterLease, operation: (pending: Pending<Item>) => Promise<Value>, signal?: AbortSignal): Promise<Value> {
    const writer = this.#writer(lease), ticket = new Ticket();
    const job = withPending(writer, async (pending) => {
      if (ticket.canceled || !writer.active)
        throw new StoreError('WriterConflict');
      return operation(pending);
    });
    return this.#awaitJob(job, ticket, signal);
  }
  async #save(lease: WriterLease, close: boolean, signal?: AbortSignal): Promise<bigint> {
    if (this.connection.logged())
      return this.#saveLogged(lease, close, signal);
    const writer = this.#writer(lease);
    return this.run(lease, async (db, pending) => {
      if (pending.state === 'unopened')
        throw new StoreError('WriterConflict');
      const title = pending.state === 'new' ? this.initialTitle : null;
      let count: bigint;
      if (title === null && pending.items.length === 0) {
        count = pending.count;
      } else {
        try {
          count = await writeBatch(db, lease.conversation_id, pending.batchId, pending.count, pending.items, title, this.codec);
        } catch (cause) {
          if (cause instanceof JournalError)
            throw mapError(cause, lease.conversation_id);
          throw cause;
        }
      }
      pending.state = 'existing';
      pending.count = count;
      pending.items.length = 0;
      pending.batchId = randomUUID();
      pending.acceptedAtMs = acceptedAtMs();
      if (close)
        writer.active = false;
      return count;
    }, signal);
  }
  async #saveLogged(lease: WriterLease, close: boolean, signal?: AbortSignal): Promise<bigint> {
    const writer = this.#writer(lease), database = this.connection;
    return this.#runPending(lease, async (pending) => {
      if (pending.state === 'unopened')
        throw new StoreError('WriterConflict');
      const title = pending.state === 'new' ? this.initialTitle : null;
      if (title !== null || pending.items.length !== 0) {
        let events: AgentEvent[];
        try {
          events = pending.items.map(item => decodeAgentEvent(this.codec.encode(item)));
        } catch {
          throw new StoreError('InvalidBatch');
        }
        const boundary = title !== null || events.some(event => ['turnStarted', 'turnFinished', 'conversationRolledBack'].includes(event.payload().type));
        let command;
        try {
          command = JournalCommand.new(lease.conversation_id, pending.batchId, pending.count, events, title, pending.acceptedAtMs);
        } catch {
          throw new StoreError('InvalidBatch');
        }
        try {
          const receipt = await database.write(command, { mode: boundary || close ? 'immediate' : 'automatic' });
          pending.count = receipt.result;
        } catch (cause) {
          throw new StoreError('Persistence', { diagnostic: `conversation_id=${lease.conversation_id}, batch_id=${pending.batchId}: ${String(cause)}` });
        }
      }
      pending.state = 'existing';
      pending.items.length = 0;
      pending.batchId = randomUUID();
      pending.acceptedAtMs = acceptedAtMs();
      if (close)
        writer.active = false;
      return pending.count;
    }, signal);
  }
  reserveWriter(lease: WriterLease): void {
    if (this.#writers.has(lease.conversation_id)) {
      throw new StoreError('WriterConflict');
    }
    this.#writers.set(lease.conversation_id, {
      lease: { ...lease },
      active: true,
      pending: new AsyncMutex({
        state: 'unopened',
        items: [],
        count: 0n,
        batchId: randomUUID(),
        acceptedAtMs: acceptedAtMs(),
      }),
    });
  }
  create(lease: WriterLease, signal?: AbortSignal): Promise<void> {
    return this.run(lease, async (db, pending) => {
      if (pending.state !== 'unopened')
        throw new StoreError('WriterConflict');
      let exists: boolean;
      try {
        exists = integer((await db.get('select exists(select 1 from agent_conversations where id = ?1) as present', [lease.conversation_id]))?.present) !== 0n;
      } catch {
        throw new StoreError('Unavailable');
      }
      if (exists)
        throw new StoreError('AlreadyExists');
      pending.state = 'new';
    }, signal);
  }
  resume(lease: WriterLease, signal?: AbortSignal): Promise<void> {
    return this.run(lease, async (db, pending) => {
      if (pending.state !== 'unopened')
        throw new StoreError('WriterConflict');
      let row;
      try {
        row = await db.get('select durable_count from agent_conversations where id = ?1', [lease.conversation_id]);
      } catch {
        throw new StoreError('Unavailable');
      }
      if (row === undefined) {
        throw new StoreError('NotFound', { conversation_id: lease.conversation_id });
      }
      try {
        const count = integer(row.durable_count);
        if (count < 0n)
          throw new Error('negative u64');
        pending.count = count;
      } catch {
        throw new StoreError('Unavailable');
      }
      pending.state = 'existing';
    }, signal);
  }
  append(lease: WriterLease, items: readonly Item[], signal?: AbortSignal): Promise<void> {
    return this.#runPending(lease, async (pending) => {
      if (pending.state === 'unopened')
        throw new StoreError('WriterConflict');
      if (pending.items.length + items.length > 500) {
        throw new StoreError('InvalidBatch');
      }
      pending.items.push(...items.map(item => this.cloneItem(item)));
    }, signal);
  }
  persist(lease: WriterLease, signal?: AbortSignal): Promise<bigint> {
    return this.#save(lease, false, signal);
  }
  flush(lease: WriterLease, signal?: AbortSignal): Promise<bigint> {
    return this.#save(lease, false, signal);
  }
  async shutdown(lease: WriterLease, signal?: AbortSignal): Promise<bigint> {
    const count = await this.#save(lease, true, signal);
    try {
      await this.connection.materialize();
    } catch (cause) {
      throw new StoreError('Persistence', { diagnostic: String(cause) });
    }
    this.discard(lease);
    return count;
  }
  discard(lease: WriterLease): void {
    const writer = this.#writers.get(lease.conversation_id);
    if (writer?.lease.writer_id === lease.writer_id) {
      writer.active = false;
      this.#writers.delete(lease.conversation_id);
    }
  }
  async history(query: HistoryQuery, signal?: AbortSignal): Promise<HistoryPage<Item>> {
    const ticket = new Ticket();
    const job = (async () => {
      let guard;
      try {
        guard = await this.connection.lock();
      } catch (cause) {
        throw new StoreError('Persistence', { diagnostic: String(cause) });
      }
      try {
        return await readHistory(guard.raw, query, this.codec);
      } catch (cause) {
        if (cause instanceof JournalError)
          throw mapError(cause, query.conversation_id);
        throw cause;
      } finally {
        await guard.close();
      }
    })();
    return this.#awaitJob(job, ticket, signal);
  }
}

export function mapError(error: JournalError, conversationId: string): StoreError {
  switch (error.code) {
    case 'NotFound': return new StoreError('NotFound', { conversation_id: conversationId });
    case 'AlreadyExists': return new StoreError('AlreadyExists');
    case 'RevisionConflict':
    case 'BatchConflict':
    case 'Archived':
    case 'LegacyMigrationIncomplete': return new StoreError('WriterConflict');
    case 'InvalidInput': return new StoreError('InvalidBatch');
    case 'Corrupt': return new StoreError('CorruptHistory');
    case 'Unavailable': return new StoreError('Unavailable');
  }
}

function acceptedAtMs(): bigint {
  const now = BigInt(Date.now());
  return now < 0n ? 0n : now > 0xffffffffffffffffn ? 0xffffffffffffffffn : now;
}
