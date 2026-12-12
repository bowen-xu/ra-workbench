import { text as sqlText } from '../../storage/sql-values.mts';
// Original repository/subtasks.rs, c54f796: bounded scheduling metadata; authoritative content remains in conversations.
import { parse as parseUuid, stringify as stringifyUuid } from '../../runtime/uuid.mts';
import type { SubtaskSpec } from '@research-assistant/agent-core/subtasks';
import { hasControl, isNilUuid, utf8Length } from '@research-assistant/agent-core/primitives';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import type { Connection } from '../../storage/connection.mts';

export type Status = 'running' | 'completed' | 'canceled' | 'failed' | 'recovery_required';

export class SubtaskStorageError extends Error {
  constructor(readonly code: 'Storage' | 'Invalid') {
    super(code === 'Storage' ? 'subtask storage unavailable' : 'invalid subtask record');
  }
}

export interface Record {
  readonly child_conversation_id: string;
  readonly parent_conversation_id: string;
  readonly parent_context_snapshot_id: string;
  readonly child_context_snapshot_id: string;
  readonly depth: number;
  readonly model_calls: number;
  readonly tool_calls: number;
  readonly approved_servers: ReadonlySet<string>;
  readonly status: Status;
  readonly created_at: string;
  readonly finished_at: string | null;
}
const serversSerde = defineSerde<readonly string[]>({ kind: 'array', item: { kind: 'string' } });

async function storage<T>(body: () => Promise<T>): Promise<T> {
  try {
    return await body();
  } catch (cause) {
    throw cause instanceof SubtaskStorageError ? cause : new SubtaskStorageError('Storage');
  }
}

function parseServers(value: string): ReadonlySet<string> {
  let servers;
  try {
    servers = serversSerde.decode(Buffer.from(value));
  } catch {
    throw new SubtaskStorageError('Invalid');
  }
  if (servers.some(server => server === '' || utf8Length(server) > 128n || hasControl(server))) {
    throw new SubtaskStorageError('Invalid');
  }
  return new Set(servers);
}

function decode(row: Readonly<globalThis.Record<string, unknown>>): Record {
  const depth = BigInt(row.depth as bigint);
  const models = BigInt(row.model_calls as bigint);
  const tools = BigInt(row.tool_calls as bigint);
  if (depth < 1n || depth > 2n || models < 0n || models > 0xffffffffn || tools < 0n || tools > 0xffffffffn) {
    throw new SubtaskStorageError('Invalid');
  }
  const parse = (value: unknown) => {
    try {
      return stringifyUuid(parseUuid(String(value)));
    } catch {
      throw new SubtaskStorageError('Invalid');
    }
  };
  const state = String(row.status);
  if (!['running', 'completed', 'canceled', 'failed', 'recovery_required'].includes(state)) {
    throw new SubtaskStorageError('Invalid');
  }
  return {
    child_conversation_id: parse(row.child_conversation_id),
    parent_conversation_id: parse(row.parent_conversation_id),
    parent_context_snapshot_id: parse(row.parent_context_snapshot_id),
    child_context_snapshot_id: parse(row.child_context_snapshot_id),
    depth: Number(depth),
    model_calls: Number(models),
    tool_calls: Number(tools),
    approved_servers: parseServers(String(row.approved_servers_json)),
    status: state as Status,
    created_at: String(row.created_at),
    finished_at: row.finished_at === null ? null : String(row.finished_at),
  };
}

export async function findByChild(db: Connection, child: string): Promise<Record | null> {
  if (isNilUuid(child))
    throw new SubtaskStorageError('Invalid');
  return storage(async () => {
    const row = await db.get('select child_conversation_id,parent_conversation_id,parent_context_snapshot_id,child_context_snapshot_id,depth,model_calls,tool_calls,approved_servers_json,status,created_at,finished_at from agent_subtasks where child_conversation_id=?1', [child]);
    return row === undefined ? null : decode(row);
  });
}

export async function listForParent(db: Connection, parent: string, limit: number): Promise<Record[]> {
  if (isNilUuid(parent) || limit === 0 || limit > 128) {
    throw new SubtaskStorageError('Invalid');
  }
  return storage(async () => (await db.all('select child_conversation_id,parent_conversation_id,parent_context_snapshot_id,child_context_snapshot_id,depth,model_calls,tool_calls,approved_servers_json,status,created_at,finished_at from agent_subtasks where parent_conversation_id=?1 order by created_at desc limit ?2', [parent, limit])).map(decode));
}

export async function insert(db: Connection, spec: SubtaskSpec): Promise<void> {
  if ([
    spec.child_conversation_id,
    spec.parent_conversation_id,
    spec.child_context_snapshot_id,
    spec.parent_context_snapshot_id,
  ].some(isNilUuid) || spec.depth === 0 || spec.depth > 2) {
    throw new SubtaskStorageError('Invalid');
  }
  let servers;
  try {
    servers = new TextDecoder().decode(serversSerde.encode([...spec.approved_servers]));
  } catch {
    throw new SubtaskStorageError('Invalid');
  }
  await storage(() => db.run("insert into agent_subtasks(child_conversation_id,parent_conversation_id,parent_context_snapshot_id,child_context_snapshot_id,depth,model_calls,tool_calls,approved_servers_json,status) values(?1,?2,?3,?4,?5,?6,?7,?8,'running')", [
    spec.child_conversation_id,
    spec.parent_conversation_id,
    spec.parent_context_snapshot_id,
    spec.child_context_snapshot_id,
    spec.depth,
    BigInt.asIntN(64, spec.model_calls),
    BigInt.asIntN(64, spec.tool_calls),
    servers,
  ]));
}

export async function finish(db: Connection, child: string, status: Status): Promise<void> {
  if (isNilUuid(child))
    throw new SubtaskStorageError('Invalid');
  if (BigInt((await storage(() => db.run("update agent_subtasks set status=?1,finished_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') where child_conversation_id=?2 and status='running'", [status, child]))).changes) !== 1n) {
    throw new SubtaskStorageError('Invalid');
  }
}

async function transaction<T>(db: Connection, body: () => Promise<T>): Promise<T> {
  return storage(async () => {
    await db.exec('BEGIN IMMEDIATE');
    try {
      const value = await body();
      await db.exec('COMMIT');
      return value;
    } catch (cause) {
      await db.exec('ROLLBACK');
      throw cause;
    }
  });
}

export async function recoverOnStartup(db: Connection): Promise<bigint> {
  return transaction(db, async () => {
    const changed = await db.run("update agent_subtasks set status='recovery_required',finished_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') where status='running'");
    const rows = await db.all("select child_conversation_id,(select json_extract(item.payload_json,'$.payload.outcome') from agent_items item where item.conversation_id=task.child_conversation_id and json_extract(item.payload_json,'$.payload.type')='turnFinished' order by item.ordinal desc limit 1) as outcome from agent_subtasks task where task.status='recovery_required'");
    for (const row of rows) {
      if (['completed', 'canceled', 'failed'].includes(String(row.outcome))) {
        await db.run("update agent_subtasks set status=?1 where child_conversation_id=?2 and status='recovery_required'", [sqlText(row.outcome), sqlText(row.child_conversation_id)]);
      }
    }
    return BigInt(changed.changes);
  });
}

export async function reconcileTerminal(db: Connection, child: string): Promise<boolean> {
  if (isNilUuid(child))
    throw new SubtaskStorageError('Invalid');
  return transaction(db, async () => {
    const row = await db.get("select (select json_extract(item.payload_json,'$.payload.outcome') from agent_items item where item.conversation_id=task.child_conversation_id and json_extract(item.payload_json,'$.payload.type')='turnFinished' order by item.ordinal desc limit 1) as outcome from agent_subtasks task where task.child_conversation_id=?1 and task.status='recovery_required'", [child]);
    if (row === undefined || !['completed', 'canceled', 'failed'].includes(String(row.outcome))) {
      return false;
    }
    return BigInt((await db.run("update agent_subtasks set status=?1 where child_conversation_id=?2 and status='recovery_required'", [sqlText(row.outcome), child])).changes) === 1n;
  });
}

export async function claimForResume(db: Connection, child: string): Promise<boolean> {
  if (isNilUuid(child))
    throw new SubtaskStorageError('Invalid');
  return BigInt((await storage(() => db.run("update agent_subtasks set status='running',finished_at=null where child_conversation_id=?1 and status='recovery_required'", [child]))).changes) === 1n;
}

export async function releaseResumeClaim(db: Connection, child: string): Promise<boolean> {
  if (isNilUuid(child))
    throw new SubtaskStorageError('Invalid');
  return BigInt((await storage(() => db.run("update agent_subtasks set status='recovery_required',finished_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') where child_conversation_id=?1 and status='running'", [child]))).changes) === 1n;
}

export async function bindRetryContext(db: Connection, child: string, previous: string, retry: string): Promise<boolean> {
  if ([child, previous, retry].some(isNilUuid) || previous === retry) {
    throw new SubtaskStorageError('Invalid');
  }
  return BigInt((await storage(() => db.run("update agent_subtasks set child_context_snapshot_id=?1 where child_conversation_id=?2 and child_context_snapshot_id=?3 and status='running'", [retry, child, previous]))).changes) === 1n;
}
